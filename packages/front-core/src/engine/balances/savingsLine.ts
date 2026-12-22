import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { holdingCatalog, type DeploymentHoldings } from "@obsidion/core/oxide"
import { highestRate } from "@obsidion/core/savingsRate"
import type { WithdrawalRecord } from "../../core/services/bridge/types"
import {
  assetUsd,
  holdingValue,
  type HoldingPrice,
} from "../../core/services/holdings/holdingFigures"
import type { ChainReads, SavingsPrice, SavingsPriceRead } from "../../oxide/chainReads"
import {
  balanceToMove,
  type BackupRotationRecord,
  type TokenAmount,
} from "../backup/backupRotations"
import { WalletError } from "../errors"
import type { MoveDirection, MoveRecord } from "../moves/moveTransition"
import type { QueryState } from "../runtime/query"
import type { Service } from "../runtime/service"
import type { Session, CorePage } from "../session/session"
import type { RecordSet } from "../store/persistentStore"
import type { Loaded } from "../store/recordSource"
import { derived, memoryStore, type ReadonlyStore } from "../store/store"
import { balanceScope, type BalanceEntry } from "./balances"
import {
  holdingEarned,
  holdingEarnedPending,
  holdingLedger,
  lineMoves,
  type HoldingLedger,
  type LedgerBurn,
} from "./holdingLedger"
import { savingsHoldings, selectHoldings, startsMoves, type HoldingLine } from "./holdings"
import type { ObsidionAccount } from "@obsidion/sdk"

export interface SavingsPosition {
  shares: bigint
  value: bigint
  sharePrice: bigint
  rate?: bigint
  readAt: number
  shareDecimals: number
  assetDecimals: number
  sharesReadAt?: number
  sharesAnchor?: number
  sharesToken?: string
}

export interface SavingsLineFigures {
  line: HoldingLine
  price?: SavingsPrice
  shares?: bigint
  position: SavingsPosition | null
  ledger: HoldingLedger
}

export interface SavingsLine {
  lines: readonly SavingsLineFigures[]
  hydrated: boolean
  sharesReadAt: ReadonlyMap<string, number>
}

export const NO_SAVINGS: ReadonlyStore<SavingsLine> = memoryStore<SavingsLine>({
  lines: [],
  hydrated: false,
  sharesReadAt: new Map(),
}).readonly

export async function sharePriceAt(
  chain: Pick<ChainReads, "holdings" | "holdingPrice">,
  portal: string,
  signal?: AbortSignal,
): Promise<bigint> {
  const { holdings } = await chain.holdings.read(signal)
  const holding = holdings.find((h) => h.held.portal.toLowerCase() === portal.toLowerCase())
  if (!holding) throw new WalletError("invariant", `no holding is held at ${portal}`)
  return (await chain.holdingPrice(holding).read(signal)).sharePrice
}

const ready = <T>(state: QueryState<T>) => (state.status === "ready" ? state.value : undefined)

export function selectHoldingPrices(
  holdings: QueryState<DeploymentHoldings>,
  prices: QueryState<readonly SavingsPriceRead[]>,
): ReadonlyMap<string, HoldingPrice> {
  const byToken = new Map(
    (ready(prices) ?? []).flatMap((read) =>
      "failed" in read ? [] : [[read.holding.l2Token.toLowerCase(), read] as const],
    ),
  )
  return new Map(
    (ready(holdings)?.holdings ?? []).flatMap((holding) => {
      const price = byToken.get(holding.l2Token.toLowerCase())
      return price ? [[holding.id, price] as const] : []
    }),
  )
}

export function selectSavingsListed(
  holdings: QueryState<DeploymentHoldings>,
  listed: readonly string[] | undefined,
): boolean {
  const deployment = ready(holdings)
  return !!deployment && holdingCatalog(deployment, listed).holdings.length > 0
}

export function selectSavingsLine(
  listed: readonly string[] | undefined,
  holdings: QueryState<DeploymentHoldings>,
  prices: QueryState<readonly SavingsPriceRead[]>,
  balances: RecordSet<BalanceEntry>,
  scope: string | undefined,
  moves: readonly MoveRecord[],
  burns: readonly WithdrawalRecord[],
): SavingsLine {
  const deployment = ready(holdings)
  const held =
    deployment && scope !== undefined
      ? selectHoldings(holdingCatalog(deployment, listed), deployment, balances, scope)
      : []
  const byId = new Map<string, LedgerBurn>(burns.map((b) => [b.localId, b]))
  const entryOf = (holding: { l2Token: string }) => {
    const token = holding.l2Token.toLowerCase()
    return balances.records.find((e) => e.scope === scope && e.token.toLowerCase() === token)
  }
  const lines = held.map((line): SavingsLineFigures => {
    const token = line.l2Token.toLowerCase()
    const read = ready(prices)?.find((p) => p.holding.l2Token.toLowerCase() === token)
    const price = read && !("failed" in read) ? read : undefined
    const entry = entryOf(line)
    const position: SavingsPosition | null =
      entry && price
        ? {
            shares: entry.atomic,
            value: holdingValue(entry.atomic, price),
            sharePrice: price.sharePrice,
            ...(price.rate === undefined ? {} : { rate: price.rate }),
            readAt: price.readAt,
            shareDecimals: price.shareDecimals,
            assetDecimals: price.assetDecimals,
            ...(entry.readAt === undefined ? {} : { sharesReadAt: entry.readAt }),
            ...(entry.anchor === undefined ? {} : { sharesAnchor: entry.anchor }),
            sharesToken: entry.token,
          }
        : null
    const ledger = holdingLedger(lineMoves(moves, line.holdingIds), byId)
    return {
      line,
      ...(price ? { price } : {}),
      ...(entry ? { shares: entry.atomic } : {}),
      position,
      ledger,
    }
  })
  return {
    lines,
    hydrated:
      !!deployment &&
      (lines.length === 0
        ? deployment.holdings.every((holding) => entryOf(holding) !== undefined)
        : prices.status !== "pending" && lines.every((l) => l.shares !== undefined)),
    sharesReadAt: new Map(
      (deployment?.holdings ?? []).flatMap((holding) => {
        const at = entryOf(holding)?.readAt
        return at === undefined ? [] : [[holding.id, at] as const]
      }),
    ),
  }
}

const usdAsRead = (position: SavingsPosition): bigint => assetUsd(position.value, position)

export function savingsTotal(savings: SavingsLine, usdOf = usdAsRead): bigint | undefined {
  let total: bigint | undefined
  for (const { shares, position } of savings.lines) {
    if (position) total = (total ?? 0n) + usdOf(position)
    else if (shares !== 0n) return undefined
  }
  return total
}

export function selectSavingsEarned(savings: SavingsLine, usdOf = usdAsRead): bigint | undefined {
  if (savingsTotal(savings) === undefined) return undefined
  const idle = ({ shares, ledger }: SavingsLineFigures) => !shares && ledger.counted === 0
  if (savings.lines.every(idle)) return undefined
  let earned = 0n
  for (const { position, ledger } of savings.lines) {
    const { value = 0n, shares = 0n, shareDecimals = 0 } = position ?? {}
    const own = holdingEarned(ledger, value, shares, shareDecimals)
    if (own === undefined) return undefined
    if (position) earned += assetUsd(own, position) + usdOf(position) - usdAsRead(position)
  }
  return earned
}

export const selectEarnedPending = (savings: SavingsLine): boolean =>
  savings.lines.some(({ ledger }) => holdingEarnedPending(ledger))

export function selectSavingsRate(
  savings: SavingsLine,
  arriving: ReadonlyMap<string, bigint> = new Map(),
): bigint | undefined {
  let weight = 0n
  let weighted = 0n
  let first: bigint | undefined
  for (const { line, shares, position, price } of savings.lines) {
    const coming = line.holdingIds.reduce((sum, id) => sum + (arriving.get(id) ?? 0n), 0n)
    if ((!shares && coming === 0n) || price?.rate === undefined) continue
    first ??= price.rate
    const value = (position ? usdAsRead(position) : 0n) + coming
    weight += value
    weighted += value * price.rate
  }
  return weight > 0n ? weighted / weight : first
}

export const moveInLine = (savings: SavingsLine): SavingsLineFigures | undefined => {
  const listed = moveLines(savings, "in")
  const top = highestRate(listed.map(({ price }) => price?.rate))
  return listed.find(({ price }) => price?.rate === top)
}

export function selectSavingsTokens(
  holdings: QueryState<DeploymentHoldings>,
  listed: readonly string[] | undefined,
): ReadonlyMap<string, string> | undefined {
  const deployment = ready(holdings)
  if (!deployment) return undefined
  const tokens = new Map<string, string>()
  for (const holding of savingsHoldings(deployment, listed)) {
    const token = holding.held.underlying.toLowerCase()
    if (!tokens.has(token)) tokens.set(token, holding.id)
  }
  return tokens
}

export const selectBackupShares = (
  lines: readonly SavingsLineFigures[],
  rotations: readonly BackupRotationRecord[],
  address: string | undefined,
  oneKey?: readonly TokenAmount[],
): ReadonlyMap<string, bigint> =>
  new Map(
    lines.flatMap(({ line, position }) => {
      const owed = balanceToMove(
        rotations,
        address,
        position?.sharesToken,
        position?.sharesAnchor,
        oneKey,
      )
      return owed > 0n ? [[line.id, owed] as const] : []
    }),
  )

const CENT = 10n ** BigInt(DEFAULT_DECIMALS - 2)

type PricedLine = SavingsLineFigures & { position: SavingsPosition }

export function moveOutSource(savings: SavingsLine): PricedLine | undefined {
  const priced = savings.lines.filter(
    (l): l is PricedLine => l.position !== null && startsMoves(l.line),
  )
  const listed = priced.filter(({ line }) => !line.exitOnly)
  const lines = [...priced.filter(({ line }) => line.exitOnly), ...listed]
  return lines.find(({ position }) => usdAsRead(position) >= CENT) ?? listed[0] ?? lines[0]
}

export function moveLine(
  savings: SavingsLine,
  direction: MoveDirection,
  picked?: string,
): SavingsLineFigures | undefined {
  const movable = savings.lines.filter(({ line }) => startsMoves(line))
  if (picked === undefined)
    return direction === "in" ? moveInLine(savings) : moveOutSource(savings) ?? movable[0]
  const asked = movable.find(({ line }) => line.id === picked)
  return direction === "in" && asked?.line.exitOnly ? undefined : asked
}

export const moveLines = (savings: SavingsLine, direction: MoveDirection) =>
  savings.lines.filter(
    ({ line, shares }) =>
      startsMoves(line) && (direction === "in" ? !line.exitOnly : (shares ?? 0n) > 0n),
  )

export const selectOfferedRate = (savings: SavingsLine): bigint | undefined =>
  moveInLine(savings)?.price?.rate

export const selectVaultSwappable = (
  savings: SavingsLine,
  targets: ReadonlyMap<string, readonly string[]>,
  holdingId?: string,
): boolean =>
  moveLines(savings, "out").some(
    ({ line }) =>
      (holdingId === undefined || line.id === holdingId) && (targets.get(line.id)?.length ?? 0) > 0,
  )

export interface SavingsPage {
  config: CorePage["config"]
  chain: Pick<ChainReads, "holdings" | "savingsPrices">
}

export function savingsLine(
  session: Pick<Session, "moves" | "withdrawals"> & { page: SavingsPage },
  account: Service<ObsidionAccount>,
  balances: { view: ReadonlyStore<RecordSet<BalanceEntry>> },
): ReadonlyStore<SavingsLine> {
  const { page } = session
  return derived(
    [
      page.chain.holdings,
      page.chain.savingsPrices,
      balances.view,
      account,
      session.moves.view,
      session.withdrawals.list,
    ] as const,
    (holdings, price, balances, owner, moves, burns: Loaded<WithdrawalRecord>) =>
      selectSavingsLine(
        page.config.holdings,
        holdings,
        price,
        balances,
        owner.status === "ready"
          ? balanceScope(page.config.network, owner.value.getCompleteAddress().toString())
          : undefined,
        moves.records,
        burns.records,
      ),
  )
}
