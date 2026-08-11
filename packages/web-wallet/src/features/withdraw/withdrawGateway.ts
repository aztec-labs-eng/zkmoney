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
import type { Address } from "viem"
import { createPublicClient } from "viem"
import {
  ContractService,
  L1WithdrawalFinalizationReader,
  loadClaimFpcPolicy,
  nextOperationId,
  type ClaimSponsorContext,
  type ObsidionAccount,
  type ObsidionWallet,
  type TokenService,
} from "@obsidion/sdk"
import {
  resolveWithdrawalWiring,
  WithdrawalStorage,
  WithdrawalTrackingService,
  type AddressScreener,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { getConfig, l1Transport } from "../../config/env"
import { getOxideTuple } from "../../config/oxideTuple"
import { WebStorageAdapter } from "../../platform/storage/WebStorageAdapter"
import { noteSubscribed, subscribeContext } from "../onboarding/accountSetup"

/** Progress stages for the withdraw screen's StageProgress list. */
export type WithdrawStage = "building" | "proving" | "submitting"

export function getWithdrawalStore(): WithdrawalStorage {
  return WithdrawalStorage.get(new WebStorageAdapter())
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

/** ClaimFPC coordinates + the subscribe leg when the live FPC lacks one (see accountSetup.ts). */
async function sponsorContext(deps: WithdrawDeps): Promise<ClaimSponsorContext> {
  const [{ policy, fpcAddress }, fpcArtifact] = await Promise.all([
    loadClaimFpcPolicy(deps.contractService),
    deps.contractService.getArtifactForContract(DEFAULT_CONTRACTS.claimFpc),
  ])
  if (!fpcAddress)
    throw new Error("No ClaimFPC on this network — sponsored withdrawals unavailable")
  return {
    fpcAddress,
    fpcArtifact,
    policy,
    subscribe: await subscribeContext({
      wallet: deps.wallet,
      account: deps.account,
      config: getConfig(),
      fpcAddress,
      fpcArtifact,
    }),
  }
}

function generateLocalId(): string {
  const rand = Math.random().toString(36).slice(2, 10)
  return `wdraw_${Date.now().toString(36)}_${rand}`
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
export async function submitSponsoredWithdrawal(
  deps: WithdrawDeps,
  recipient: Address,
  amountDisplay: string,
  onStage: (stage: WithdrawStage) => void,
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
  const sponsor = await sponsorContext(deps)
  const operationId = nextOperationId("withdraw")
  const localId = generateLocalId()

  await store.create({
    localId,
    operationId,
    recipient,
    recipientProvenance: "saved-recipient",
    amount: amountDisplay,
    tokenSymbol: token.symbol,
    phase: "submitting",
    startTime: Date.now(),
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
    onStage("submitting")
    const mined = await store.markMined(
      localId,
      result.txHash,
      result.blockNumber,
      result.amount.toString(),
    )
    const tracker = await ensureWithdrawalTracker(deps.wallet)
    await tracker?.watch(mined)
    return mined
  } catch (err) {
    const message = err instanceof Error ? err.message : "Withdrawal failed"
    await store.patch(localId, { phase: "failed", error: message }).catch(() => {})
    throw err
  }
}
