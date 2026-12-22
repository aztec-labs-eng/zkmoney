import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { bestEffort, bestEffortSync, WalletError } from "@obsidion/core/errors"
import type { FrozenDepositDescriptor, OxideEnvTuple } from "@obsidion/core/types"
import { TokenService, type ObsidionWallet } from "@obsidion/sdk"
import type { Account } from "@aztec-labs/aztec.js/account"
import {
  scanRefundableDeposits,
  scanSweptDeposits,
  paylinkRefundEligibility,
  type RefundableDeposit,
  type RefundableSipaSource,
  type PaylinkTransaction,
  type Transaction,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import type { Address, PublicClient } from "viem"

export function countPendingWithdrawals(records: readonly WithdrawalRecord[]): number {
  return records.filter((r) => r.phase !== "done" && r.phase !== "failed").length
}

export interface HistoricResidualSummary {
  tuple: OxideEnvTuple
  balance: bigint
  frozen: boolean
  sweptDeposits: number
  inTransitDeposits: number
  inTransitAmount: bigint
  waitingDeposits: number
  waitingAmount: bigint
  unverifiedMoves?: number
  paylinkEscrows: number
  lockedPaylinks: PaylinkTransaction[]
  frozenLinks: PaylinkTransaction[]
  paylinkCandidates: PaylinkTransaction[]
  incomplete: boolean
  hasResiduals: boolean
  awaitingFreeze: boolean
  awaitingFeature?: boolean
}

export function awaitingFreezeResidual(
  tuple: OxideEnvTuple,
  balance: bigint,
  incomplete: boolean,
): HistoricResidualSummary {
  return {
    tuple,
    balance,
    frozen: false,
    sweptDeposits: 0,
    inTransitDeposits: 0,
    inTransitAmount: 0n,
    waitingDeposits: 0,
    waitingAmount: 0n,
    paylinkEscrows: 0,
    lockedPaylinks: [],
    frozenLinks: [],
    paylinkCandidates: [],
    incomplete,
    hasResiduals: balance > 0n,
    awaitingFreeze: true,
  }
}

export interface HistoricResidualDeps {
  wallet: ObsidionWallet
  account: Account
  publicClient: PublicClient
  current: OxideEnvTuple
  historic: OxideEnvTuple[]
  rows: readonly Transaction[]
  frozenSource?(
    tuple: OxideEnvTuple,
    depositDescriptors: () => Promise<FrozenDepositDescriptor[]>,
  ): Promise<
    | {
        notes: bigint
        links: bigint
        deposits: number
        waiting: number
        waitingAmount: bigint
        unverifiedMoves?: number
      }
    | undefined
  >
  sipaDiscovery?: {
    sources(tuple: OxideEnvTuple): Promise<readonly RefundableSipaSource[]>
    scanRange(tuple: OxideEnvTuple): Promise<{ fromBlock: bigint; toBlock: bigint }>
    consumed(tuple: OxideEnvTuple, deposits: readonly RefundableDeposit[]): Promise<boolean[]>
  }
  nowSec: number | null
}

export function isHistoricPaylinkRow(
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
  const nowSec = deps.nowSec
  const currentTimestampMs = Date.parse(deps.current.timestamp)

  return Promise.all(
    deps.historic.map(async (tuple) => {
      let balance = 0n
      let frozen = false
      let frozenUnknown = false
      let incomplete = false
      let sweptDeposits = 0
      let inTransitDeposits = 0
      let inTransitAmount = 0n
      let waitingDeposits = 0
      let waitingAmount = 0n
      let unverifiedMoves = 0
      const target = async () => {
        const range = await deps.sipaDiscovery!.scanRange(tuple)
        return {
          publicClient: deps.publicClient,
          portal: tuple.portal as Address,
          token: tuple.token as Address,
          fromBlock: range.fromBlock,
          head: range.toBlock,
        }
      }
      let swept: ReturnType<typeof scanSweptDeposits> | undefined
      const sweptScan = () =>
        (swept ??= (async () => {
          const sources = (await deps.sipaDiscovery?.sources(tuple)) ?? []
          if (!sources.length) return { descriptors: [], inTransit: [] }
          return scanSweptDeposits(await target(), sources)
        })())
      const frozenRead = await bestEffort(
        "refund.unchecked",
        (async () => {
          const refundable = await deps.frozenSource?.(
            tuple,
            async () => (await sweptScan()).descriptors,
          )
          frozen = refundable !== undefined
          if (refundable !== undefined) {
            balance = refundable.notes + refundable.links
            sweptDeposits = refundable.deposits
            waitingDeposits = refundable.waiting
            waitingAmount = refundable.waitingAmount
            unverifiedMoves = refundable.unverifiedMoves ?? 0
            const { inTransit } = await sweptScan()
            inTransitDeposits = inTransit.length
            inTransitAmount = inTransit.reduce((sum, d) => sum + d.balance, 0n)
          }
          return true
        })().catch((error: unknown) => {
          throw new WalletError("refund.unchecked", tuple.portal, { cause: error })
        }),
      )
      if (!frozenRead) {
        incomplete = true
        frozenUnknown = true
      }
      const live = !frozen && !incomplete
      if (live) {
        const read = await bestEffort(
          "balance.unread",
          (async () => {
            const tokenService = await TokenService.create(
              deps.wallet,
              deps.account,
              AztecAddress.fromStringUnsafe(tuple.l2Token),
            )
            return tokenService.getBalance(deps.account)
          })().catch((error: unknown) => {
            throw new WalletError("balance.unread", tuple.l2Token, { cause: error })
          }),
        )
        if (read === undefined) incomplete = true
        else balance = read
      }

      if (deps.sipaDiscovery && live) {
        const scanned = await bestEffort(
          "scan.incomplete",
          (async () => {
            const sources = await deps.sipaDiscovery!.sources(tuple)
            if (sources.length > 0) {
              const scan = await scanRefundableDeposits(await target(), sources, (deposits) =>
                deps.sipaDiscovery!.consumed(tuple, deposits),
              )
              sweptDeposits = scan.refundable.length
              inTransitDeposits = scan.inTransit.length
              inTransitAmount = scan.inTransit.reduce((sum, d) => sum + d.balance, 0n)
            }
            return true
          })().catch((error: unknown) => {
            throw new WalletError("scan.incomplete", tuple.portal, { cause: error })
          }),
        )
        if (!scanned) incomplete = true
      }

      let paylinkEscrows = 0
      const lockedPaylinks: PaylinkTransaction[] = []
      const paylinkCandidates: PaylinkTransaction[] = []
      const frozenLinks: PaylinkTransaction[] = []
      bestEffortSync(
        "unknown",
        () => {
          for (const row of deps.rows) {
            const p = row as PaylinkTransaction
            if (!isHistoricPaylinkRow(p, tuple, currentTimestampMs)) continue
            if (frozen || frozenUnknown) {
              frozenLinks.push(p)
              continue
            }
            const atZero = paylinkRefundEligibility(p, 0)
            if (!atZero.eligible && atZero.reason !== "within-window") continue
            paylinkCandidates.push(p)
            if (nowSec === null) continue
            const { eligible, reason } = paylinkRefundEligibility(p, nowSec)
            if (eligible) paylinkEscrows++
            else if (reason === "within-window") lockedPaylinks.push(p)
          }
        },
        undefined,
      )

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
        frozen,
        sweptDeposits,
        inTransitDeposits,
        inTransitAmount,
        waitingDeposits,
        waitingAmount,
        unverifiedMoves,
        paylinkEscrows,
        lockedPaylinks,
        paylinkCandidates,
        frozenLinks,
        incomplete,
        awaitingFreeze: false,
        hasResiduals:
          balance > 0n ||
          sweptDeposits > 0 ||
          inTransitDeposits > 0 ||
          waitingDeposits > 0 ||
          paylinkEscrows > 0 ||
          paylinkCandidates.length > 0,
      }
    }),
  )
}
