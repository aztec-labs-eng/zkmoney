/**
 * Residual-funds probe over the retired oxide deployments (`versions.<v>.history[]`). A historic
 * portal may still hold user value in three forms: a private balance on its l2Token, a swept SIPA
 * deposit that was never claimed, and a paylink escrow that was never claimed or refunded. The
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
  enumerateRefundableDeposits,
  paylinkRefundEligibility,
  type PaylinkTransaction,
  type SIPADepositRecord,
  type Transaction,
} from "@obsidion/front-core"
import type { Address, PublicClient } from "viem"

export interface HistoricResidualSummary {
  tuple: OxideEnvTuple
  /** Private balance on the historic l2Token (raw units). */
  balance: bigint
  /** Swept-but-unclaimed SIPA deposits attributable to the historic portal. */
  sweptDeposits: number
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
  records: readonly SIPADepositRecord[]
  rows: Transaction[]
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
  const recipient = deps.account.getAddress().toString()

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
      } catch {
        // Under-report; next boot retries.
      }

      let sweptDeposits = 0
      // Skip the L1 log reads entirely when this account has no deposit records.
      const accountRecords = deps.records.filter(
        (r) => r.recipientL2Address.toLowerCase() === recipient.toLowerCase(),
      )
      if (accountRecords.length > 0) {
        try {
          // Attribution is structural: message keys read against the historic portal come back
          // null for sweeps that entered a different deployment, and those fall out.
          const refundable = await enumerateRefundableDeposits({
            records: accountRecords,
            l1Reads: createDepositExitL1Reads(deps.publicClient, tuple.portal as Address),
            recipientL2Address: recipient,
            includeLocallyClaimed: false,
          })
          sweptDeposits = refundable.length
          // ponytail: unbounded-fromBlock getLogs per SIPA; add a fromBlock anchor if mainnet
          // RPCs complain.
        } catch {
          // Under-report; next boot retries.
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

      return {
        tuple,
        balance,
        sweptDeposits,
        paylinkEscrows,
        hasResiduals: balance > 0n || sweptDeposits > 0 || paylinkEscrows > 0,
      }
    }),
  )
}
