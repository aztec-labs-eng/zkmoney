/**
 * Residual-funds probe over the retired oxide deployments (`versions.<v>.history[]`). A historic
 * portal may still hold user value as a private balance on its l2Token, a SIPA deposit still in
 * transit or swept-but-unclaimed, or a paylink escrow that was never claimed/refunded. The
 * migration-detected modal shows iff any historic deployment reports residuals — re-checked every
 * boot until drained, so there is no persisted "seen" state to go stale.
 *
 * Each probe runs in its own try/catch: one failing deployment or probe must not hide residuals
 * the other probes found, and a partial answer only ever under-reports (the next boot retries).
 */
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { TokenService, type ObsidionWallet } from "@obsidion/sdk"
import type { Account } from "@aztec/aztec.js/account"
import {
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
  /** Creator paylink escrows on the historic token still claimable/refundable. */
  paylinkEscrows: number
  hasResiduals: boolean
}

export interface HistoricResidualDeps {
  wallet: ObsidionWallet
  account: Account
  publicClient: PublicClient
  current: OxideEnvTuple
  historic: OxideEnvTuple[]
  rows: Transaction[]
  /**
   * Chain/PXE-only SIPA discovery for one historic deployment. The caller binds note sync, the
   * retiring token balance, and the L2 nullifier check because those need the unlocked wallet/node.
   */
  sipaDiscovery?: {
    sources(tuple: OxideEnvTuple): Promise<readonly RefundableSipaSource[]>
    scanRange: { fromBlock: bigint; toBlock: bigint }
    balance(tuple: OxideEnvTuple, sipaAddress: string): Promise<bigint>
    claimed(
      tuple: OxideEnvTuple,
      deposit: RefundableDeposit<{ toString(): string }>,
    ): Promise<boolean>
  }
  /** Claim-window clock for paylink eligibility. Default: now. */
  nowSec?: number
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

export async function probeHistoricResiduals(
  deps: HistoricResidualDeps,
): Promise<HistoricResidualSummary[]> {
  const nowSec = deps.nowSec ?? Math.floor(Date.now() / 1000)
  const currentTimestampMs = Date.parse(deps.current.timestamp)

  return Promise.all(
    deps.historic.map(async (tuple) => {
      let balance = 0n
      try {
        // Explicit-address pin — a service created without one captures the live registry slot.
        const tokenService = await TokenService.create(
          deps.wallet,
          deps.account,
          AztecAddress.fromStringUnsafe(tuple.l2Token),
        )
        balance = await tokenService.getBalance(deps.account)
      } catch (error) {
        // Under-report; next boot retries.
        console.warn(`[migration] balance probe failed for historic token ${tuple.l2Token}:`, error)
      }

      let sweptDeposits = 0
      let inTransitDeposits = 0
      if (deps.sipaDiscovery) {
        try {
          const sources = await deps.sipaDiscovery.sources(tuple)
          const scan = await scanRefundableDeposits({
            sources,
            l1Reads: createDepositExitL1Reads(
              deps.publicClient,
              tuple.portal as Address,
              deps.sipaDiscovery.scanRange,
            ),
            readErrorsThrow: true,
            readSipaBalance: (address: string) => deps.sipaDiscovery!.balance(tuple, address),
            isClaimed: (deposit: RefundableDeposit<{ toString(): string }>) =>
              deps.sipaDiscovery!.claimed(tuple, deposit),
          })
          sweptDeposits = scan.refundable.length
          inTransitDeposits = scan.inTransit.length
        } catch (error) {
          // Under-report; next boot retries.
          console.warn(`[migration] SIPA scan failed for historic portal ${tuple.portal}:`, error)
        }
      }

      let paylinkEscrows = 0
      try {
        paylinkEscrows = deps.rows.filter((row) => {
          const p = row as PaylinkTransaction
          return (
            isHistoricPaylinkRow(p, tuple, currentTimestampMs) &&
            paylinkRefundEligibility(p, nowSec).eligible
          )
        }).length
      } catch {
        // Under-report; next boot retries.
      }

      console.info(
        `[migration] probe ${tuple.l2Token.slice(0, 10)}: balance=${balance} swept=${sweptDeposits} inTransit=${inTransitDeposits} escrows=${paylinkEscrows}`,
      )
      return {
        tuple,
        balance,
        sweptDeposits,
        inTransitDeposits,
        paylinkEscrows,
        hasResiduals:
          balance > 0n || sweptDeposits > 0 || inTransitDeposits > 0 || paylinkEscrows > 0,
      }
    }),
  )
}
