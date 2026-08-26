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
import { NO_FROM } from "@aztec/aztec.js/account"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { Address, Hash } from "viem"
import { createPublicClient, parseUnits } from "viem"
import {
  DEFAULT_DECIMALS,
  SWAP_ON_WITHDRAW_RELAYER_TIP,
  WITHDRAW_PROCESSOR_TIP,
} from "@obsidion/core/constants"
import {
  buildClaimSponsorPayload,
  claimFpcSponsoredFee,
  ContractService,
  ensureContractRegisteredInPXE,
  getSipaBroadcasterArtifact,
  L1WithdrawalFinalizationReader,
  nextOperationId,
  planSwapOnWithdraw,
  SIPABroadcasterContract,
  swapBroadcastCall,
  type ClaimSponsorContext,
  type ObsidionAccount,
  type ObsidionWallet,
  type SwapOnWithdrawPlan,
  type TokenService,
} from "@obsidion/sdk"
import {
  newWithdrawalLocalId,
  resolveWithdrawalWiring,
  WithdrawalStorage,
  WithdrawalTrackingService,
  type AddressScreener,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { getConfig, l1Transport } from "../../config/env"
import { getOxideTuple, requireTupleField } from "../../config/oxideTuple"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { maybeRefuelFpc } from "../fees/fpcRefuel"
import { claimSponsorContext, noteSubscribed } from "../onboarding/accountSetup"
import { runUserFlow } from "../provingGate"
import type { WithdrawalReceiveAsset } from "./withdrawAssets"

/** Progress stages the modal's proving view renders. */
export type WithdrawStage = "building" | "proving" | "submitting"

export function getWithdrawalStore(): WithdrawalStorage {
  return WithdrawalStorage.get(webStorage)
}

let trackerBoot: Promise<WithdrawalTrackingService | null> | undefined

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
      const wiring = resolveWithdrawalWiring(await getOxideTuple(config), BigInt(config.l1ChainId))
      if (!wiring) return null
      const publicClient = createPublicClient({
        chain: config.l1Chain,
        transport: l1Transport(config),
      })
      const finalizationReader = new L1WithdrawalFinalizationReader(
        publicClient as unknown as ConstructorParameters<typeof L1WithdrawalFinalizationReader>[0],
        { portal: wiring.portal, pool: wiring.pool },
      )
      const tracker = WithdrawalTrackingService.get({
        store: getWithdrawalStore(),
        node: wallet.node,
        finalizationReader,
        portalContext: wiring.portalContext,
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
 * A throw after the burn submitted would strand a mined burn as `failed`, so
 * the catch keeps the record: `failed` here only ever reflects pre-mine
 * errors (the sponsored send resolves only after the L2 receipt), and the
 * message is preserved for the activity row.
 */
export function submitSponsoredWithdrawal(
  deps: WithdrawDeps,
  recipient: Address,
  amountDisplay: string,
  onStage: (stage: WithdrawStage) => void,
  recipientAlias?: string,
  receiveAsset: WithdrawalReceiveAsset = "DAI",
): Promise<WithdrawalRecord> {
  return runUserFlow(() =>
    submitSponsoredWithdrawalFlow(
      deps,
      recipient,
      amountDisplay,
      onStage,
      recipientAlias,
      receiveAsset,
    ),
  )
}

/** Everything the swap leg needs beyond the plan, resolved from the manifest tuple up front. */
interface SwapLeg {
  plan: SwapOnWithdrawPlan
  swapEscrowFactory: Address
  dai: Address
  broadcaster: string
}

async function submitSponsoredWithdrawalFlow(
  deps: WithdrawDeps,
  recipient: Address,
  amountDisplay: string,
  onStage: (stage: WithdrawStage) => void,
  /** User label for the recipient; shown by the sheet and the activity row. */
  recipientAlias?: string,
  receiveAsset: WithdrawalReceiveAsset = "DAI",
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
  const sponsor = await claimSponsorContext(deps)
  const operationId = nextOperationId("withdraw")
  const localId = newWithdrawalLocalId()

  // A non-DAI output burns to oxide's counterfactual SwapEscrow instead of the recipient. The
  // plan (escrow address + the args it commits to) must exist before the record does: the nonce
  // in the record is the only recovery handle if the broadcast below never lands.
  const swapOutput = receiveAsset === "DAI" ? undefined : receiveAsset
  let swap: SwapLeg | undefined
  if (swapOutput) {
    const tuple = await getOxideTuple(getConfig())
    const swapEscrowFactory = requireTupleField(tuple, "swapEscrowFactory") as Address
    swap = {
      plan: planSwapOnWithdraw({
        swapEscrowFactory,
        output: swapOutput,
        l1Recipient: recipient,
        amount: parseUnits(amountDisplay, DEFAULT_DECIMALS),
        processorTip: WITHDRAW_PROCESSOR_TIP,
        proverTip: 0n,
        relayerTip: SWAP_ON_WITHDRAW_RELAYER_TIP,
      }),
      swapEscrowFactory,
      dai: requireTupleField(tuple, "token") as Address,
      broadcaster: requireTupleField(tuple, "l2SipaBroadcaster"),
    }
  }

  await store.create({
    localId,
    operationId,
    recipient,
    recipientProvenance: "saved-recipient",
    recipientAlias: recipientAlias?.trim() || undefined,
    amount: amountDisplay,
    tokenSymbol: token.symbol,
    phase: "submitting",
    startTime: Date.now(),
    ...(swap
      ? {
          swapOutput,
          swapEscrow: swap.plan.escrow,
          swapNonce: swap.plan.escrowArgs.nonce,
          swapRelayerTip: swap.plan.escrowArgs.relayerTip.toString(),
        }
      : {}),
  })

  try {
    onStage("proving")
    const result = await deps.tokenService.exitToL1PrivateSponsored(
      EthAddress.fromString(swap ? swap.plan.escrow : recipient),
      amountDisplay,
      sponsor,
      { operationId, userAccount: deps.account },
    )
    if (sponsor.subscribe) noteSubscribed(deps.account, sponsor.fpcAddress)
    maybeRefuelFpc(deps)
    onStage("submitting")
    let mined = await store.markMined(
      localId,
      result.txHash,
      result.blockNumber,
      result.amount.toString(),
      WITHDRAW_PROCESSOR_TIP.toString(),
    )
    if (swap) {
      // The broadcast is what tells relayers the escrow exists. It rides its own sponsored tx
      // (the ClaimFPC batch is at its 4-call cap with a withdrawal aboard) AFTER the burn: a
      // failure here parks the funds at the escrow — recoverable from the record's swap fields —
      // while the reverse order could broadcast a withdrawal that never happens.
      try {
        const broadcastTxHash = await sponsorSwapBroadcast(deps, sponsor, swap)
        const latest = store.get(localId) ?? mined
        mined = await store.patch(localId, {
          phase: latest.phase,
          swapBroadcastTxHash: broadcastTxHash,
        })
      } catch (err) {
        // The burn already mined, so the record must survive: the withdrawal itself is fine and
        // the swap stays executable once the escrow's deploy args are re-broadcast.
        console.error("swap-on-withdraw: L1-operation broadcast failed — re-broadcast needed", err)
      }
    }
    const tracker = await ensureWithdrawalTracker(deps.wallet)
    await tracker?.watch(mined)
    return mined
  } catch (err) {
    const message = err instanceof Error ? err.message : "Withdrawal failed"
    // A cancel thrown from the "proving" stage callback lands before the burn: drop the seed
    // rather than leaving a failed row behind.
    if (message === "Cancelled") await store.remove(localId).catch(() => {})
    else await store.patch(localId, { phase: "failed", error: message }).catch(() => {})
    throw err
  }
}

/**
 * Sponsor the L2 broadcast that tells relayers to deploy the swap escrow and run the swap once
 * the withdrawal lands. Same ClaimFPC rail as the SIPA broadcast in `sipaGateway`, minus the
 * subscribe leg: the burn tx just before this one consumed any pending subscription claim, so
 * this always rides plain `sponsor`. The call itself is permissionless — no authwit, no TEE leg.
 */
async function sponsorSwapBroadcast(
  deps: WithdrawDeps,
  sponsor: ClaimSponsorContext,
  swap: SwapLeg,
): Promise<Hash | undefined> {
  const wallet = deps.wallet
  const user = deps.account.getAddress()
  const address = AztecAddress.fromStringUnsafe(swap.broadcaster)
  const artifact = await getSipaBroadcasterArtifact()
  // Withdraw is reachable without the deposit feature's SIPA-discovery boot, so the broadcaster
  // may not be in this PXE yet.
  await ensureContractRegisteredInPXE(wallet.pxe, wallet.node, address, () =>
    Promise.resolve(artifact),
  )
  const broadcaster = SIPABroadcasterContract.at(address, artifact as never, wallet as never)
  const interaction = swapBroadcastCall(broadcaster, swap.plan, {
    swapEscrowFactory: swap.swapEscrowFactory,
    dai: swap.dai,
  })
  const broadcastCall = (await interaction.request()).calls[0]!
  const innerCalls = [broadcastCall]
  const payload = await buildClaimSponsorPayload({
    fpcAddress: sponsor.fpcAddress,
    fpcArtifact: sponsor.fpcArtifact,
    policy: sponsor.policy,
    user,
    innerCalls,
    // The broadcast matches by address or the `ByAny` entry — no class witness needed.
    classWitnesses: [],
  })
  const sent = await wallet.sendTx(payload, {
    from: NO_FROM,
    sendMessagesAs: user,
    additionalScopes: [user],
    fee: claimFpcSponsoredFee(sponsor.policy, innerCalls),
  })
  const receipt = (sent as { receipt?: { txHash?: { toString(): string } } }).receipt
  return receipt?.txHash?.toString() as Hash | undefined
}
