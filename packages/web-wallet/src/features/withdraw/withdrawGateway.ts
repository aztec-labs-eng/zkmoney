/**
 * The L2→L1 withdrawal rail for the browser, composing the shared machinery
 * (`TokenService.exitToL1PrivateSponsored`, `WithdrawalStorage`,
 * `WithdrawalTrackingService`, `resolveWithdrawalWiring`) over browser
 * collaborators. The burn is ClaimFPC-sponsored — web has no fee service, so
 * the FPC batch is the only fee rail — and finalization is oxide's headless
 * relayer: once the burn is mined this module only ARMS the chain watcher.
 *
 * The tracker singleton needs the wallet's node plus an sdk
 * `L1WithdrawalFinalizationReader` over the tuple's portal/pool; front-core
 * originates no contract call. Boot is memoized per page load and re-armed by
 * `useWithdrawals` whenever a wallet is available.
 */
import { EthAddress } from "@aztec/aztec.js/addresses"
import type { ContractFunctionInteraction } from "@aztec/aztec.js/contracts"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { TxHash } from "@aztec/stdlib/tx"
import type { Address, Hex } from "viem"
import { createPublicClient, parseUnits } from "viem"
import { DEFAULT_DECIMALS, WITHDRAW_PROCESSOR_TIP } from "@obsidion/core/constants"
import {
  buildWithdrawMeta,
  ContractService,
  createWithdrawEventSource,
  ensureContractRegisteredInPXE,
  fetchWithdrawalsWithIds,
  getSipaBroadcasterArtifact,
  L1SwapEscrowReader,
  L1WithdrawalFinalizationReader,
  planSwapOnWithdraw,
  SIPABroadcasterContract,
  swapBroadcastCall,
  type ObsidionAccount,
  type ObsidionWallet,
  type SwapOnWithdrawOutput,
  type SwapOnWithdrawPlan,
  type SwapSimulation,
  type TokenService,
} from "@obsidion/sdk"
import {
  deriveSwapEscrowRecoveryKey,
  rebuildWithdrawals,
  resolveWithdrawalWiring,
  withdrawalRecipients,
  type WithdrawalDeployment,
  WithdrawalStorage,
  WithdrawalTrackingService,
  type AddressScreener,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { getConfig, l1Transport } from "../../config/env"
import { getOxideTuple, requireTupleField } from "../../config/oxideTuple"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { maybeRefuelFpc } from "../fees/fpcRefuel"
import { currentFpcFundingCut } from "../fees/fpcFundingCut"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { claimSponsorContext, noteSubscribed } from "../onboarding/claimSponsorship"
import { RAIL_REGISTERED } from "../onboarding/rails"
import { SubmittedTxError, runTrackedFlow, runUserFlow } from "../provingGate"
import type { WithdrawalReceiveAsset } from "./withdrawAssets"

/** Progress stages the modal's proving view renders. */
export type WithdrawStage = "building" | "proving" | "submitting"

/** What a swap route commits to at confirm: the tip the escrow pays, and the estimate the record keeps. */
export type SwapCommit = Pick<SwapSimulation, "relayerTip" | "amountOut" | "decimals">

export function getWithdrawalStore(): WithdrawalStorage {
  return WithdrawalStorage.get(webStorage)
}

let trackerBoot: Promise<WithdrawalTrackingService | null> | undefined

function l1Client() {
  const config = getConfig()
  return createPublicClient({ chain: config.l1Chain, transport: l1Transport(config) })
}

/** The live deployment's withdrawal coordinates, stamped on every new record. */
export async function currentDeployment(): Promise<WithdrawalDeployment | undefined> {
  const config = getConfig()
  const tuple = await getOxideTuple(config)
  const wiring = resolveWithdrawalWiring(tuple, BigInt(config.l1ChainId))
  return wiring ? { portal: wiring.portal, pool: wiring.pool, l2Token: tuple.l2Token } : undefined
}

/**
 * The withdrawal a burn tx published, read from its tx effect — the authoritative amount and tip,
 * as opposed to whatever the caller believed it was burning. Undefined off the oxide rails.
 */
export async function publishedBurn(node: ObsidionWallet["node"], l2TxHash: string) {
  const config = getConfig()
  const wiring = resolveWithdrawalWiring(await getOxideTuple(config), BigInt(config.l1ChainId))
  if (!wiring) return undefined
  const { withdrawals } = await fetchWithdrawalsWithIds(
    node,
    TxHash.fromString(l2TxHash),
    wiring.portalContext,
  )
  return withdrawals[0]
}

/**
 * Boot (once per page load) and resume the chain watcher. Returns null when
 * the manifest lacks the oxide-rails coordinates — withdrawals are simply
 * unavailable there. A failed boot is not sticky; the next call retries.
 */
export function ensureWithdrawalTracker(
  wallet: ObsidionWallet,
): Promise<WithdrawalTrackingService | null> {
  if (!trackerBoot) {
    const boot = (async () => {
      const config = getConfig()
      const tuple = await getOxideTuple(config)
      const wiring = resolveWithdrawalWiring(tuple, BigInt(config.l1ChainId))
      if (!wiring) return null
      const publicClient = l1Client() as unknown as ConstructorParameters<
        typeof L1WithdrawalFinalizationReader
      >[0]
      const readerFor = (d: { portal: Hex; pool: Hex }) =>
        new L1WithdrawalFinalizationReader(publicClient, { portal: d.portal, pool: d.pool })
      const tracker = WithdrawalTrackingService.get({
        store: getWithdrawalStore(),
        node: wallet.node,
        finalizationReader: readerFor(wiring),
        portalContext: wiring.portalContext,
        // A burn on a since-retired deployment finalizes on ITS portal, not the live one.
        readerForDeployment: readerFor,
        // The swap leg watches the escrow itself; the factory comes off each record.
        swapEscrowReader: new L1SwapEscrowReader(publicClient, {
          dai: requireTupleField(tuple, "token") as Address,
        }),
      })
      await tracker.resumeAll()
      return tracker
    })()
    trackerBoot = boot
    boot.catch(() => {
      if (trackerBoot === boot) trackerBoot = undefined
    })
  }
  return trackerBoot
}

let rescan: Promise<WithdrawalRecord[]> | undefined

/**
 * Once per page load: rebuild the records this browser lost from the account's own `Withdraw`
 * events and arm the watcher for them. Reading the events syncs PXE first, so a fresh device gets
 * its whole history. Resolves to the records created; a failed pass is not sticky.
 */
export function rescanWithdrawals(
  wallet: ObsidionWallet,
  tokenService: Pick<TokenService, "fetchTokenInformation">,
): Promise<WithdrawalRecord[]> {
  if (!rescan) {
    const pass = (async () => {
      const identity = loadWalletIdentity()
      if (!identity) return []
      const token = await tokenService.fetchTokenInformation()
      const rebuilt = await rebuildWithdrawals({
        source: createWithdrawEventSource({
          wallet,
          tokenAddress: token.address,
          accountAddress: identity.address,
        }),
        store: getWithdrawalStore(),
        tokenSymbol: token.symbol,
        deployment: await currentDeployment(),
      })
      if (rebuilt.length === 0) return rebuilt
      const tracker = await ensureWithdrawalTracker(wallet)
      for (const record of rebuilt) await tracker?.watch(record)
      return rebuilt
    })()
    rescan = pass
    pass.catch(() => {
      if (rescan === pass) rescan = undefined
    })
  }
  return rescan
}

export interface WithdrawDeps {
  wallet: ObsidionWallet
  account: ObsidionAccount
  tokenService: TokenService
  contractService: ContractService
  screener: AddressScreener
}

/**
 * Run a sponsored withdrawal end to end: seed the record pre-sign (a refresh
 * mid-prove finds it as in-flight), burn via the ClaimFPC batch, then
 * `markMined` + arm the watcher. The record is the source of truth from here —
 * oxide's relayer finalizes on L1 and the tracker walks the phases to `done`.
 *
 * `failed` only ever reflects a burn that never reached `markMined`: the sponsored
 * send resolves only after the L2 receipt, and arming the watcher after
 * `markMined` is fenced off from the failure path, so a mined burn is never
 * rewritten as `failed`. A burn that may have been sent stays open with its hash
 * for the watcher to settle.
 */
export function submitSponsoredWithdrawal(
  deps: WithdrawDeps,
  recipient: Address,
  amountDisplay: string,
  onStage: (stage: WithdrawStage) => void,
  recipientAlias?: string,
  receiveAsset: WithdrawalReceiveAsset = "DAI",
  swap?: SwapCommit,
  /** The screen's id for this withdrawal, so its cancel controls reach it. */
  operationId?: string,
): Promise<WithdrawalRecord> {
  return runUserFlow(
    () =>
      submitSponsoredWithdrawalFlow(
        deps,
        recipient,
        amountDisplay,
        onStage,
        recipientAlias,
        receiveAsset,
        swap,
        operationId,
      ),
    { operationId },
  )
}

/** The swap leg, fully built during planning: the plan the record persists and the broadcast riding
 *  the burn tx. */
export interface SwapLeg {
  output: SwapOnWithdrawOutput
  plan: SwapOnWithdrawPlan
  /** The factory the escrow address was derived from; stored so a later exit targets the same one. */
  factory: Address
  broadcast: ContractFunctionInteraction
  /** Recovery metadata carried by account withdrawals. */
  meta: Fr[]
}

/**
 * Plan the swap leg of a burn. A non-DAI output burns to oxide's counterfactual SwapEscrow instead
 * of the recipient, and the SIPABroadcaster L1-operation broadcast that tells relayers to deploy it
 * rides the SAME sponsored tx as the burn (`teeUnsignedInteractions`, oxide's own seam) — a mined
 * burn implies a mined broadcast. Call it before the record exists, so a bad manifest aborts with
 * nothing persisted and the escrow args land on the record pre-sign. Undefined for DAI.
 */
export async function planSwapLeg(
  wallet: ObsidionWallet,
  receiveAsset: WithdrawalReceiveAsset,
  recipient: Address,
  amount: bigint,
  commit?: SwapCommit,
  recoveryAddress?: Address,
): Promise<SwapLeg | undefined> {
  if (receiveAsset === "DAI") return undefined
  if (!commit) throw new Error("Swap fee unavailable, withdraw DAI instead.")
  const tuple = await getOxideTuple(getConfig())
  const swapEscrowFactory = requireTupleField(tuple, "swapEscrowFactory") as Address
  const fpcFundingCut = await currentFpcFundingCut()
  const nonce = Fr.random().toString() as Hex
  const recovery = recoveryAddress ?? (await swapRecoveryAddress(nonce))
  const plan = planSwapOnWithdraw({
    swapEscrowFactory,
    output: receiveAsset,
    l1Recipient: recipient,
    amount,
    processorTip: WITHDRAW_PROCESSOR_TIP,
    proverTip: 0n,
    fpcFundingCut,
    relayerTip: commit.relayerTip,
    recoveryAddress: recovery,
    nonce,
  })
  const broadcast = await buildSwapBroadcast(wallet, plan, {
    swapEscrowFactory,
    dai: requireTupleField(tuple, "token") as Address,
    broadcaster: requireTupleField(tuple, "l2SipaBroadcaster"),
  })
  return {
    output: receiveAsset,
    plan,
    broadcast,
    factory: swapEscrowFactory,
    meta: buildWithdrawMeta({
      swap: {
        output: receiveAsset,
        recipient,
        factory: swapEscrowFactory,
        recoveryAddress: recovery,
        relayerTip: plan.escrowArgs.relayerTip,
        nonce,
      },
    }),
  }
}

/** What a swap leg writes on the record pre-sign, plus the confirm-time quote for the detail sheet. */
export function swapRecordFields(
  swap: SwapLeg | undefined,
  quote?: SwapCommit,
): Partial<WithdrawalRecord> {
  if (!swap) return {}
  return {
    swapOutput: swap.output,
    swapEscrow: swap.plan.escrow,
    swapEscrowFactory: swap.factory,
    swapRecoveryAddress: swap.plan.escrowArgs.recoveryAddress,
    swapNonce: swap.plan.escrowArgs.nonce,
    swapRelayerTip: swap.plan.escrowArgs.relayerTip.toString(),
    swapEstimatedOut: quote?.amountOut.toString(),
    swapOutputDecimals: quote?.decimals,
  }
}

async function submitSponsoredWithdrawalFlow(
  deps: WithdrawDeps,
  recipient: Address,
  amountDisplay: string,
  onStage: (stage: WithdrawStage) => void,
  /** User label for the recipient; shown by the sheet and the activity row. */
  recipientAlias?: string,
  receiveAsset: WithdrawalReceiveAsset = "DAI",
  /**
   * The simulation the user confirmed: the escrow commits to its tip, and the record keeps its estimate
   * for the detail sheet. Required for a swap route — without a simulated tip there is nothing to offer
   * the relayer.
   */
  swapCommit?: SwapCommit,
  operationId?: string,
): Promise<WithdrawalRecord> {
  const store = getWithdrawalStore()
  await store.load()
  onStage("building")

  // Re-screen at the commit point, before any record or burn exists: oxide's relayer enforces
  // the same policy at batching time, where a blocked recipient means a burned-but-never-
  // finalized withdrawal. A screener throw (verdict unknown) also aborts — fail closed. For a
  // swap withdrawal the burn recipient is a fresh counterfactual escrow, so this screen on the
  // swap-output recipient is the only meaningful one.
  const verdict = await deps.screener.screen(recipient)
  if (!verdict.compliant) {
    throw new Error(verdict.reason?.message ?? "This address can't receive withdrawals")
  }

  const token = await deps.tokenService.fetchTokenInformation()
  const sponsor = await claimSponsorContext(deps, RAIL_REGISTERED)

  const swap = await planSwapLeg(
    deps.wallet,
    receiveAsset,
    recipient,
    parseUnits(amountDisplay, DEFAULT_DECIMALS),
    swapCommit,
  )
  const fpcFundingCut = await currentFpcFundingCut()

  let seededId: string | undefined
  const tracked = runTrackedFlow(
    {
      kind: "withdraw",
      record: {
        recipient,
        recipientProvenance: "saved-recipient",
        recipientAlias: recipientAlias?.trim() || undefined,
        amount: amountDisplay,
        rawAmount: parseUnits(amountDisplay, DEFAULT_DECIMALS).toString(),
        processorTip: WITHDRAW_PROCESSOR_TIP.toString(),
        fpcFundingCut: fpcFundingCut.toString(),
        tokenSymbol: token.symbol,
        phase: "submitting",
        startTime: Date.now(),
        deployment: await currentDeployment(),
        ...swapRecordFields(swap, swapCommit),
      },
    },
    async ({ queueId: localId, operationId }) => {
      seededId = localId
      onStage("proving")
      const seeded = store.get(localId)
      if (!seeded) throw new Error("withdrawal record missing before the burn")
      // Off the persisted record, so what the burn pays can never drift from what was written.
      const result = await deps.tokenService.exitToL1PrivateSponsored(
        EthAddress.fromString(withdrawalRecipients(seeded).release),
        amountDisplay,
        sponsor,
        {
          operationId,
          userAccount: deps.account,
          ...(swap ? { teeUnsignedInteractions: [swap.broadcast], meta: swap.meta } : {}),
        },
      )
      const mined = await store.markMined(
        localId,
        result.txHash,
        result.blockNumber,
        result.amount.toString(),
        WITHDRAW_PROCESSOR_TIP.toString(),
      )
      // The burn is irreversible and oxide's relayer finalizes it regardless, so a watcher boot/arm
      // failure must not touch the record. `useWithdrawals` re-arms on the next mount.
      try {
        const tracker = await ensureWithdrawalTracker(deps.wallet)
        await tracker?.watch(mined)
      } catch (armErr) {
        console.warn(
          "[withdrawGateway] watcher arm failed after mine (re-armed on next mount):",
          armErr,
        )
      }
      return { txHash: result.txHash, record: mined }
    },
    { operationId, node: deps.wallet.node },
  )
  const { record } = await tracked.catch(async (err: unknown) => {
    // The burn may still land: the tracker settles the record the runner kept open.
    const kept = err instanceof SubmittedTxError && seededId ? store.get(seededId) : undefined
    if (kept) {
      await ensureWithdrawalTracker(deps.wallet)
        .then((tracker) => tracker?.watch(kept))
        .catch((armErr) =>
          console.warn("[withdrawGateway] watcher arm failed (re-armed on next mount):", armErr),
        )
    }
    throw err
  })
  if (sponsor.subscribe) noteSubscribed(deps.account, sponsor.fpcAddress, sponsor.railId)
  maybeRefuelFpc({ ...deps, fpc: { address: sponsor.fpcAddress, artifact: sponsor.fpcArtifact } })
  onStage("submitting")
  return record
}

/** The escrow's recovery signer for `nonce`; needs the unlocked passkey secret. */
async function swapRecoveryAddress(nonce: Hex): Promise<Address> {
  const msk = await getAuthService().getSecretKey()
  if (!msk) throw new Error("Unlock your wallet with your passkey and try again.")
  return deriveSwapEscrowRecoveryKey(msk, nonce).address
}

/**
 * Build the L1-operation broadcast that rides the burn batch as a TEE-unsigned call: a
 * permissionless SIPABroadcaster call (no authwit, no TEE leg) carrying the factory `deploy`
 * calldata for `l1-operations` relayers.
 */
async function buildSwapBroadcast(
  wallet: ObsidionWallet,
  plan: SwapOnWithdrawPlan,
  addresses: { swapEscrowFactory: Address; dai: Address; broadcaster: string },
): Promise<ContractFunctionInteraction> {
  const address = AztecAddress.fromStringUnsafe(addresses.broadcaster)
  const artifact = await getSipaBroadcasterArtifact()
  // Withdraw is reachable without the deposit feature's SIPA-discovery boot, so the broadcaster
  // may not be in this PXE yet.
  await ensureContractRegisteredInPXE(wallet.pxe, wallet.node, address, () =>
    Promise.resolve(artifact),
  )
  const broadcaster = SIPABroadcasterContract.at(address, artifact as never, wallet as never)
  return swapBroadcastCall(broadcaster, plan, addresses)
}
