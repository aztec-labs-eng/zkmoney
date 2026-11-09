import {
  holdingCatalog,
  type DeploymentHoldings,
  type SkyEscrowHolding,
} from "@obsidion/core/oxide"
import {
  balanceScope,
  derived,
  memoryStore,
  holdingLedger,
  holdingValue,
  selectHoldings,
  type BalanceEntry,
  type HoldingLine,
  type HoldingLedger,
  type LedgerBurn,
  type MoveRecord,
  type QueryState,
  type ReadonlyStore,
  type RecordSet,
  type Service,
  type WithdrawalRecord,
  type Loaded,
  WalletError,
} from "@obsidion/front-core"
import type { ObsidionAccount } from "@obsidion/sdk"
import type { Session } from "../../session/session"
import type { PageChain, SavingsPrice } from "../../session/pageChain"

/** The shares held, valued at the vault's price. */
export interface SavingsPosition {
  shares: bigint
  /** What the shares redeem for, in the vault asset's base units. */
  value: bigint
  /** What one whole share redeems for. */
  sharePrice: bigint
  /** The yearly rate at `RATE_SCALE`; absent when unread. */
  rate?: bigint
  /** When the price was read. */
  readAt: number
  shareDecimals: number
  /** When the balance store last wrote the shares: a claim counts as arriving until then. */
  sharesReadAt?: number
}

/** The account's Sky line, valued at the vault's price. */
export interface SavingsLine {
  /** The profile's Sky holding, or an unlisted one the account holds shares of, exit-only. */
  line?: HoldingLine
  /** The price of the line's shares; undefined until read, or where it is another line's. */
  price?: SavingsPrice
  /** Null until the shares and their price are read. */
  position: SavingsPosition | null
  /** What the line's moves say its shares cost; absent without a line. */
  ledger?: HoldingLedger
  /** The shares are read and the first price read has answered, with a price or not. */
  hydrated: boolean
}

/** A visitor's: it holds no Savings. */
export const NO_SAVINGS: ReadonlyStore<SavingsLine> = memoryStore<SavingsLine>({
  position: null,
  hydrated: false,
}).readonly

/** The holding Savings prices: the profile's Sky holding, else the deployment's first. */
export function savingsHolding(
  deployment: DeploymentHoldings,
  listed: readonly string[],
): SkyEscrowHolding | undefined {
  const { holdings } = holdingCatalog(deployment.holdings, listed)
  return [...holdings, ...deployment.holdings].find(
    (h): h is SkyEscrowHolding => h.rail === "skyEscrow",
  )
}

/** What one whole share of the holding held at `portal` redeems for. */
export async function sharePriceAt(
  chain: Pick<PageChain, "holdings" | "holdingPrice">,
  portal: string,
  signal?: AbortSignal,
): Promise<bigint> {
  const { holdings } = await chain.holdings.read(signal)
  const holding = holdings.find((h) => h.held.portal.toLowerCase() === portal.toLowerCase())
  if (!holding) throw new WalletError("invariant", `no holding is held at ${portal}`)
  return (await chain.holdingPrice(holding).read(signal)).sharePrice
}

const ready = <T>(state: QueryState<T>) => (state.status === "ready" ? state.value : undefined)

/** The line, its price and figures, from what is already read. */
export function selectSavingsLine(
  listed: readonly string[],
  holdings: QueryState<DeploymentHoldings>,
  price: QueryState<SavingsPrice | null>,
  balances: RecordSet<BalanceEntry>,
  scope: string | undefined,
  moves: readonly MoveRecord[],
  burns: readonly WithdrawalRecord[],
): SavingsLine {
  const deployment = ready(holdings)
  const lines =
    deployment && scope !== undefined
      ? selectHoldings(holdingCatalog(deployment.holdings, listed), deployment, balances, scope)
      : []
  const line = lines.find((l) => l.rail === "skyEscrow")
  const read = ready(price)
  const own = read && line && read.holding.l2Token.toLowerCase() === line.l2Token.toLowerCase()
  const entry =
    line &&
    balances.records.find(
      (e) => e.scope === scope && e.token.toLowerCase() === line.l2Token.toLowerCase(),
    )
  const shares = entry?.atomic
  const position: SavingsPosition | null =
    entry && read && own && shares !== undefined
      ? {
          shares,
          value: holdingValue(shares, read),
          sharePrice: read.sharePrice,
          ...(read.rate === undefined ? {} : { rate: read.rate }),
          readAt: read.readAt,
          shareDecimals: read.shareDecimals,
          ...(entry.readAt === undefined ? {} : { sharesReadAt: entry.readAt }),
        }
      : null
  const byId = new Map<string, LedgerBurn>(burns.map((b) => [b.localId, b]))
  const ledger =
    line &&
    holdingLedger(
      moves.filter((m) => line.holdingIds.includes(m.holdingId)),
      byId,
    )
  return {
    ...(line ? { line } : {}),
    ...(own ? { price: read } : {}),
    position,
    ...(ledger ? { ledger } : {}),
    hydrated: price.status !== "pending" && !!entry,
  }
}

/** The session's Savings line, rebuilt as its holdings, price, shares and moves change. */
export function savingsLine(
  session: Pick<Session, "page" | "moves" | "withdrawals">,
  account: Service<ObsidionAccount>,
  balances: { view: ReadonlyStore<RecordSet<BalanceEntry>> },
): ReadonlyStore<SavingsLine> {
  const { page } = session
  return derived(
    [
      page.chain.holdings,
      page.chain.savingsPrice,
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
