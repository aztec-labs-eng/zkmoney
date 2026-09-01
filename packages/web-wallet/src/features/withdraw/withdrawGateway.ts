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
import type { Address, Hex } from "viem"
import { createPublicClient } from "viem"
import { WITHDRAW_PROCESSOR_TIP } from "@obsidion/core/constants"
import {
  ContractService,
  L1WithdrawalFinalizationReader,
  nextOperationId,
  type ObsidionAccount,
  type ObsidionWallet,
  type TokenService,
} from "@obsidion/sdk"
import {
  newWithdrawalLocalId,
  resolveWithdrawalWiring,
  type WithdrawalDeployment,
  WithdrawalStorage,
  WithdrawalTrackingService,
  type AddressScreener,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { getConfig, l1Transport } from "../../config/env"
import { getOxideTuple } from "../../config/oxideTuple"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { maybeRefuelFpc } from "../fees/fpcRefuel"
import { claimSponsorContext, noteSubscribed } from "../onboarding/accountSetup"
import { runUserFlow } from "../provingGate"

/** Progress stages the modal's proving view renders. */
export type WithdrawStage = "building" | "proving" | "submitting"

export function getWithdrawalStore(): WithdrawalStorage {
  return WithdrawalStorage.get(webStorage)
}

let trackerBoot: Promise<WithdrawalTrackingService | null> | undefined

function l1Client() {
  const config = getConfig()
  return createPublicClient({ chain: config.l1Chain, transport: l1Transport(config) })
}

/** The live deployment's withdrawal coordinates, stamped on every new record. */
async function currentDeployment(): Promise<WithdrawalDeployment | undefined> {
  const config = getConfig()
  const tuple = await getOxideTuple(config)
  const wiring = resolveWithdrawalWiring(tuple, BigInt(config.l1ChainId))
  return wiring ? { portal: wiring.portal, pool: wiring.pool, l2Token: tuple.l2Token } : undefined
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
      const wiring = resolveWithdrawalWiring(await getOxideTuple(config), BigInt(config.l1ChainId))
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
): Promise<WithdrawalRecord> {
  return runUserFlow(() =>
    submitSponsoredWithdrawalFlow(deps, recipient, amountDisplay, onStage, recipientAlias),
  )
}

async function submitSponsoredWithdrawalFlow(
  deps: WithdrawDeps,
  recipient: Address,
  amountDisplay: string,
  onStage: (stage: WithdrawStage) => void,
  /** User label for the recipient; shown by the sheet and the activity row. */
  recipientAlias?: string,
): Promise<WithdrawalRecord> {
  const store = getWithdrawalStore()
  await store.load()
  onStage("building")

  // Re-screen at the commit point, before any record or burn exists: oxide's relayer enforces
  // the same policy at batching time, where a blocked recipient means a burned-but-never-
  // finalized withdrawal. A screener throw (verdict unknown) also aborts — fail closed.
  const verdict = await deps.screener.screen(recipient)
  if (!verdict.compliant) {
    throw new Error(verdict.reason?.message ?? "This address can't receive withdrawals")
  }

  const token = await deps.tokenService.fetchTokenInformation()
  const sponsor = await claimSponsorContext(deps)
  const operationId = nextOperationId("withdraw")
  const localId = newWithdrawalLocalId()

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
    deployment: await currentDeployment(),
  })

  try {
    onStage("proving")
    const result = await deps.tokenService.exitToL1PrivateSponsored(
      EthAddress.fromString(recipient),
      amountDisplay,
      sponsor,
      { operationId, userAccount: deps.account },
    )
    if (sponsor.subscribe) noteSubscribed(deps.account, sponsor.fpcAddress)
    maybeRefuelFpc({ ...deps, fpc: { address: sponsor.fpcAddress, artifact: sponsor.fpcArtifact } })
    onStage("submitting")
    const mined = await store.markMined(
      localId,
      result.txHash,
      result.blockNumber,
      result.amount.toString(),
      WITHDRAW_PROCESSOR_TIP.toString(),
    )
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
