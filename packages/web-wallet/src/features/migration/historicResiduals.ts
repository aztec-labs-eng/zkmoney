/**
 * Residual-funds probe over the retired oxide deployments (the other same-rollup entries of
 * `deployments[]`). A historic
 * portal may still hold user value as a private balance on its l2Token, a SIPA deposit still in
 * transit or swept-but-unclaimed, or a paylink escrow that was never claimed/refunded. A paylink
 * still inside its claim window is reported separately: nothing can refund it until the window
 * closes, so the modal only announces it and the pending-migration store waits it out. The
 * migration-detected modal shows iff any historic deployment reports residuals — re-checked every
 * boot until drained, so there is no persisted "seen" state to go stale.
 *
 * A deployment is probed only when this build can speak to it: its manifest entry declares the
 * token and broadcaster classes and interfaces, the build holds those artifacts and adapters, and
 * the chain runs the declared classes. Otherwise it is `unsupported` — an informational fact, never
 * a residual and never retried; an app update is what changes it.
 *
 * Each probe runs in its own try/catch: one failing deployment or probe must not hide residuals
 * the other probes found. A failed SIPA scan is reported as `incomplete`, so the modal still shows
 * and offers a retry instead of reading as "nothing to migrate".
 */
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  OxideTokenContract,
  oxideTokenAdapter,
  registerVendoredInstance,
  type ObsidionWallet,
  type OxideTupleVersions,
  type SupportedContractVersion,
  type UnsupportedReason,
} from "@obsidion/sdk"
import type { Account } from "@aztec/aztec.js/account"
import {
  BroadcasterClassMismatchError,
  createDepositExitL1Reads,
  scanRefundableDeposits,
  paylinkRefundEligibility,
  type RefundableDeposit,
  type RefundableSipaSource,
  type PaylinkTransaction,
  type Transaction,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import type { Address, PublicClient } from "viem"

/** In-flight withdrawals. Informational: their burns are already done, migration leaves them alone. */
export function countPendingWithdrawals(records: readonly WithdrawalRecord[]): number {
  return records.filter((r) => r.phase !== "done" && r.phase !== "failed").length
}

export interface HistoricResidualSummary {
  tuple: OxideEnvTuple
  /** Private balance on the historic l2Token (raw units). */
  balance: bigint
  /** Swept-but-unclaimed SIPA deposits attributable to the historic portal. */
  sweptDeposits: number
  /** Broadcast SIPAs on the historic deployment that still hold L1 funds awaiting a sweep. */
  inTransitDeposits: number
  /** Creator paylink escrows on the historic token the creator can refund now. */
  paylinkEscrows: number
  /** Creator paylinks on the historic token still inside their claim window — not refundable yet. */
  lockedPaylinks: PaylinkTransaction[]
  /** Every still-escrowed creator paylink on the historic token, window state aside — the pending lane's input. */
  paylinkCandidates: PaylinkTransaction[]
  incomplete: boolean
  /** This build cannot operate on the deployment; nothing was probed. Disjoint from `incomplete`. */
  unsupported: boolean
  unsupportedReason?: UnsupportedReason
  hasResiduals: boolean
}

export interface HistoricResidualDeps {
  wallet: ObsidionWallet
  account: Account
  publicClient: PublicClient
  current: OxideEnvTuple
  historic: OxideEnvTuple[]
  rows: Transaction[]
  /** The token and broadcaster versions a tuple declares, resolved against this build. */
  versions(tuple: OxideEnvTuple): Promise<OxideTupleVersions>
  /**
   * Chain/PXE-only SIPA discovery for one historic deployment. The caller binds note sync, the
   * retiring token balance, and the L2 nullifier check because those need the unlocked wallet/node.
   */
  sipaDiscovery?: {
    sources(
      tuple: OxideEnvTuple,
      broadcaster: SupportedContractVersion,
    ): Promise<readonly RefundableSipaSource[]>
    scanRange(tuple: OxideEnvTuple): Promise<{ fromBlock: bigint; toBlock: bigint }>
    balance(tuple: OxideEnvTuple, sipaAddress: string): Promise<bigint>
    claimed(
      tuple: OxideEnvTuple,
      deposit: RefundableDeposit<{ toString(): string }>,
    ): Promise<boolean>
  }
  /**
   * Chain-tip seconds for the claim window, or null when the tip was unreadable: paylinks are then
   * left unclassified (still recorded as candidates) rather than judged by the wall clock.
   */
  nowSec: number | null
}

/** Rows attributable to a historic deployment: tokenAddress match, or (legacy rows without one)
 *  created before the current deployment existed. */
function isHistoricPaylinkRow(
  row: PaylinkTransaction,
  tuple: OxideEnvTuple,
  currentTimestampMs: number,
): boolean {
  if (row.tokenAddress) return row.tokenAddress.toLowerCase() === tuple.l2Token.toLowerCase()
  return row.timestamp < currentTimestampMs
}

function unsupportedSummary(
  tuple: OxideEnvTuple,
  reason: UnsupportedReason,
): HistoricResidualSummary {
  console.info(`[migration] ${tuple.portal.slice(0, 10)} unsupported by this build: ${reason}`)
  return {
    tuple,
    balance: 0n,
    sweptDeposits: 0,
    inTransitDeposits: 0,
    paylinkEscrows: 0,
    lockedPaylinks: [],
    paylinkCandidates: [],
    incomplete: false,
    unsupported: true,
    unsupportedReason: reason,
    hasResiduals: false,
  }
}

export async function probeHistoricResiduals(
  deps: HistoricResidualDeps,
): Promise<HistoricResidualSummary[]> {
  const nowSec = deps.nowSec
  const currentTimestampMs = Date.parse(deps.current.timestamp)

  return Promise.all(
    deps.historic.map(async (tuple) => {
      const versions = await deps.versions(tuple)
      if (!versions.token.supported) return unsupportedSummary(tuple, versions.token.reason)
      if (!versions.broadcaster.supported) {
        return unsupportedSummary(tuple, versions.broadcaster.reason)
      }

      let balance = 0n
      try {
        // PXE-first: the retired class is registered before anything binds the address, so the
        // token is read with its own artifact and never this build's compile of it.
        const tokenAddress = AztecAddress.fromStringUnsafe(tuple.l2Token)
        const bound = await registerVendoredInstance(
          { pxe: deps.wallet.pxe as never, node: deps.wallet.node as never },
          tokenAddress,
          versions.token,
        )
        if (!bound.ok) {
          if (bound.reason === "class-mismatch") return unsupportedSummary(tuple, "class-mismatch")
          throw new Error(`no instance at ${tuple.l2Token}`)
        }
        const token = OxideTokenContract.at(
          tokenAddress,
          await versions.token.loadArtifact(),
          deps.wallet as never,
        )
        balance = await oxideTokenAdapter(versions.token.interfaceId).balanceOf(
          token,
          deps.account.getAddress(),
        )
      } catch (error) {
        // Under-report; next boot retries.
        console.warn(`[migration] balance probe failed for historic token ${tuple.l2Token}:`, error)
      }

      let sweptDeposits = 0
      let inTransitDeposits = 0
      let incomplete = false
      if (deps.sipaDiscovery) {
        try {
          const sources = await deps.sipaDiscovery.sources(tuple, versions.broadcaster)
          if (sources.length > 0) {
            const scan = await scanRefundableDeposits({
              sources,
              l1Reads: createDepositExitL1Reads(
                deps.publicClient,
                tuple.portal as Address,
                await deps.sipaDiscovery.scanRange(tuple),
              ),
              readErrorsThrow: true,
              readSipaBalance: (address: string) => deps.sipaDiscovery!.balance(tuple, address),
              isClaimed: (deposit: RefundableDeposit<{ toString(): string }>) =>
                deps.sipaDiscovery!.claimed(tuple, deposit),
            })
            sweptDeposits = scan.refundable.length
            inTransitDeposits = scan.inTransit.length
          }
        } catch (error) {
          if (error instanceof BroadcasterClassMismatchError)
            return unsupportedSummary(tuple, "class-mismatch")
          incomplete = true
          console.warn(`[migration] SIPA scan failed for historic portal ${tuple.portal}:`, error)
        }
      }

      let paylinkEscrows = 0
      const lockedPaylinks: PaylinkTransaction[] = []
      const paylinkCandidates: PaylinkTransaction[] = []
      try {
        for (const row of deps.rows) {
          const p = row as PaylinkTransaction
          if (!isHistoricPaylinkRow(p, tuple, currentTimestampMs)) continue
          // Still escrowed: every rejection except the window itself means the escrow is gone.
          const atZero = paylinkRefundEligibility(p, 0)
          if (!atZero.eligible && atZero.reason !== "within-window") continue
          paylinkCandidates.push(p)
          if (nowSec === null) continue
          const { eligible, reason } = paylinkRefundEligibility(p, nowSec)
          if (eligible) paylinkEscrows++
          else if (reason === "within-window") lockedPaylinks.push(p)
        }
      } catch {
        // Under-report; next boot retries.
      }

      console.info(
        `[migration] probe ${tuple.l2Token.slice(
          0,
          10,
        )}: balance=${balance} swept=${sweptDeposits} inTransit=${inTransitDeposits} escrows=${paylinkEscrows} locked=${
          lockedPaylinks.length
        }`,
      )
      return {
        tuple,
        balance,
        sweptDeposits,
        inTransitDeposits,
        paylinkEscrows,
        lockedPaylinks,
        paylinkCandidates,
        incomplete,
        unsupported: false,
        hasResiduals:
          incomplete ||
          balance > 0n ||
          sweptDeposits > 0 ||
          inTransitDeposits > 0 ||
          paylinkEscrows > 0 ||
          paylinkCandidates.length > 0,
      }
    }),
  )
}
