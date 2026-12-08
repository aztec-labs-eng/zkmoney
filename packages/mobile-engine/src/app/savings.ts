// The account's Savings: the shared moves and Savings line in the Session, as the app reads them.
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  derived,
  memoryStore,
  moveNet,
  moveQuotes,
  moveValue,
  openMoves,
  replayMoves,
  savingsLine,
  savingsLookup,
  savingsMoveEta,
  savingsMoveFigure,
  savingsMoveStatus,
  selectHoldingPrices,
  selectHoldingRows,
  selectOfferedRate,
  selectSavingsEstimate,
  selectSavingsRate,
  selectSavingsTokens,
  settleMoves,
  vaultSwapFigures,
  type Arriving,
  type BalanceStore,
  type FeedContext,
  type HoldingPrice,
  type Milestones,
  type MoveItem,
  type QueryState,
  type ReadonlyStore,
  type SavingsAccount,
  type SavingsLine,
  type SavingsMoveStatus,
  type SavingsMoveTiming,
  type SavingsPriceRead,
  type Service,
  type TransferScan,
} from "@obsidion/front-core/headless"
import type { HoldingWords } from "@obsidion/config-client"
import type { ObsidionAccount, TokenService } from "@obsidion/sdk"
import { fmt } from "@obsidion/wallet-features/fmt"
import { usdAtomicFloor } from "@obsidion/wallet-features/format"
import { apyPercent } from "@obsidion/wallet-features/flows/savings/apyPercent"
import { movePrices } from "@obsidion/wallet-features/flows/savings/movePrice"
import { movesPorts, type MovesSession } from "@obsidion/wallet-features/flows/savings/movesSession"
import rowCopy from "@obsidion/wallet-features/savings/SavingsMoveRow/SavingsMoveRow.copy"
import moveCopy from "@obsidion/wallet-features/savings/savingsMove.copy"
import { savingsEtaCopy } from "@obsidion/wallet-features/savings/savingsEta"
import { savingsMoveLabel } from "@obsidion/wallet-features/savings/savingsMoveLabel"
import { selectSavingsShown } from "@obsidion/wallet-features/savings/savingsShown"
import { l2TokenService } from "@obsidion/wallet-features/token/l2TokenService"
import type { ActivityItem, EngineDollars, EngineSavings, SavingsMoveState } from "../protocol"

/** What the account's Savings runs on: the Session's core over the page, with its account and Main. */
export type SavingsSession = MovesSession &
  Parameters<typeof savingsLine>[0] & {
    db: Parameters<typeof openMoves>[0]["db"]
    milestones: Milestones
    account: Service<ObsidionAccount>
    token: Service<TokenService>
    balanceStore: BalanceStore
    /** Whether the withdrawal rescan sighted a burn the moves may own. */
    sighted: ReadonlyStore<boolean>
  }

/**
 * The account's moves and Savings line, wired as the web's Session wires them (wallet-features'
 * `sessionFront.ts`, `accountWork`): the moves' ports over the account, the commands that start a
 * move, the Tasks that carry each one on and rebuild the ones another device made, the lookup that
 * adds each holding's shares to the balance scan, and the quotes a move is priced on.
 */
export function savingsWork(
  session: SavingsSession,
  scan: Pick<TransferScan, "alsoRead" | "refreshBalance">,
) {
  const { page, account, token, balanceStore } = session
  const ports = movesPorts({ ...session, account, token, balances: balanceStore.view })
  const movesDeps = {
    db: session.db,
    moves: session.moves,
    withdrawals: session.withdrawals,
    now: page.now,
    ports,
  }
  const moves = openMoves(movesDeps)
  const settle = settleMoves({ ...movesDeps, refreshBalance: () => scan.refreshBalance() })
  const replay = replayMoves({ ...movesDeps, milestones: session.milestones, settle })
  const lookup = savingsLookup({
    wallet: session.wallet,
    account,
    scan,
    lookup: async (_wallet, account) => {
      const { holdings } = await page.chain.holdings.read()
      const tokens = new Map(holdings.map((h) => [h.held.l2Token.toLowerCase(), h.held]))
      return [...tokens.values()].map((held) => async () => ({
        tokenService: await l2TokenService(page, account, held.l2Token),
      }))
    },
  })
  const moveQuote = moveQuotes(page.query, ports)
  return {
    moves,
    line: savingsLine(session, account, balanceStore),
    moveQuote,
    // The app offers no switch between vaults, so no swap is priced.
    movePrice: movePrices(page.query, { moveQuote, vaultSwapQuote: null }),
    tasks: [lookup, settle, replay],
    close() {
      ports.close()
      moves.close()
    },
  }
}

/** What the activity's feed reads of Savings, as the web's `useFeed` gives it. */
export type SavingsFeedContext = Pick<
  FeedContext,
  "balanceReadAt" | "holdingPrices" | "savingsTokens" | "savingsUnknown"
>

/**
 * What the feed needs to place Savings' money: each holding's price, when Main and each holding's
 * shares were last read, and the holding a deposit on a holding's token lands in.
 */
export function savingsFeedContext(
  holdings: ReadonlyStore<Parameters<typeof selectSavingsTokens>[0]>,
  prices: ReadonlyStore<QueryState<readonly SavingsPriceRead[]>>,
  line: ReadonlyStore<SavingsLine>,
  mainReadAt: ReadonlyStore<number | undefined>,
  listed: readonly string[] | undefined,
): ReadonlyStore<SavingsFeedContext> {
  return derived(
    [holdings, prices, line, mainReadAt] as const,
    (deployment, read, { sharesReadAt }, main): SavingsFeedContext => {
      const savingsTokens = selectSavingsTokens(deployment, listed)
      return {
        balanceReadAt: { ...(main !== undefined && { main }), holdings: sharesReadAt },
        holdingPrices: selectHoldingPrices(deployment, read),
        ...(savingsTokens ? { savingsTokens } : { savingsUnknown: true }),
      }
    },
  )
}

const dollars = (atomic: bigint | undefined): EngineDollars | undefined =>
  atomic === undefined ? undefined : { atomic: atomic.toString(), decimals: DEFAULT_DECIMALS }

/**
 * The account's Savings as the web's Savings view reads it: shown once the first balance is in,
 * its figure as last read plus what is on its way in, the rates, and each vault in the profile's
 * words. `firstBalance` holds once the account's first balance is read.
 */
export function selectSavingsView(
  line: SavingsLine,
  arriving: Pick<Arriving, "savings" | "savingsInto" | "vaultSwapping">,
  firstBalance: boolean,
  words: Readonly<Record<string, HoldingWords>>,
): EngineSavings {
  const { value, earned } = selectSavingsEstimate(line, false, 0)
  const rate = selectSavingsRate(line, arriving.savingsInto)
  const offered = selectOfferedRate(line)
  const balance = dollars(value === undefined ? undefined : value + arriving.savings)
  const coming = dollars(arriving.savings > 0n ? arriving.savings : undefined)
  const earnedSoFar = dollars(earned)
  return {
    shown: selectSavingsShown(line, firstBalance),
    complete: line.hydrated,
    ...(balance && { balance }),
    ...(coming && { arriving: coming }),
    ...(earnedSoFar && { earned: earnedSoFar }),
    ...(rate !== undefined && { rate: rate.toString(), rateText: apyPercent(rate) }),
    ...(offered !== undefined && { offered: offered.toString(), offeredText: apyPercent(offered) }),
    lines: selectHoldingRows(line, words, arriving.vaultSwapping).map((row) => {
      const name = row.words?.rateName ?? row.symbol
      const worth = dollars(row.value)
      return {
        id: row.id,
        ...(name !== undefined && { name }),
        ...(row.words && { provider: row.words.provider }),
        ...(row.rate !== undefined && {
          rate: row.rate.toString(),
          rateText: apyPercent(row.rate),
        }),
        ...(worth && { balance: worth }),
        open: !row.exitOnly && row.words !== undefined,
        terms: row.words?.terms ?? [],
      }
    }),
  }
}

/** The Savings view's Store, which holds back `shown` until the account's first balance is read. */
export function openSavings(
  milestones: Pick<Milestones, "after">,
  line: ReadonlyStore<SavingsLine>,
  arriving: ReadonlyStore<Arriving>,
  words: Readonly<Record<string, HoldingWords>>,
): { view: ReadonlyStore<EngineSavings>; close(): void } {
  const firstBalance = memoryStore(false)
  const closed = new AbortController()
  void milestones.after({ firstBalance: true }, closed.signal).then((read) => {
    if (read) firstBalance.set(true)
  })
  return {
    view: derived([line, arriving, firstBalance.readonly] as const, (savings, coming, read) =>
      selectSavingsView(savings, coming, read, words),
    ),
    close: () => closed.abort(),
  }
}

/** The vault a priced move names; absent until its asset symbol is read. */
const vaultName = (price: HoldingPrice | undefined) =>
  price && fmt(moveCopy.vaultName, { symbol: price.assetSymbol })

/** Who a move went between, as the web's `SavingsMoveRow` names it from `perspective`. */
function counterparty(
  perspective: SavingsAccount,
  direction: MoveItem["move"]["direction"],
  vault: string | undefined,
): string {
  if (!vault) return rowCopy.counterparty[perspective][direction]
  if (perspective === "savings")
    return direction === "in" ? vault : rowCopy.counterparty.savings.out
  return fmt(direction === "in" ? rowCopy.toVault : rowCopy.fromVault, { vault })
}

/** A move's pill, as the web's `SavingsMoveRow` words it. */
function statusLabel(status: SavingsMoveStatus, move: MoveItem["move"]): string {
  switch (status.kind) {
    case "stranded":
      return rowCopy.stranded
    case "failed":
      return moveCopy.failed
    case "recovered":
      return moveCopy.recovered
    case "delayed":
      return moveCopy.delayed
    case "moving":
      return move.intoHoldingId === undefined
        ? savingsMoveLabel(move.direction)
        : moveCopy.switching
  }
}

/** What a move's row reads besides its prices: its time left and where a stuck one is recovered. */
export interface MoveRowContext {
  /** The rollup's timing, which the web's row counts a move's time left from. */
  timing?: SavingsMoveTiming
  /** The time, in ms since 1970. */
  now?: number
  /** The web wallet, which recovers a move an old version left unfinished. */
  webWallet?: string
}

/**
 * The network fee a move paid, as the web's `SavingsMoveDetailModal` shows it: what the move burned
 * less what its quote's conversion returns, or a switch's own fee. Unknown until both are read.
 */
function moveFee(
  move: MoveItem["move"],
  price: HoldingPrice | undefined,
  into: HoldingPrice | undefined,
): bigint | undefined {
  if (move.intoHoldingId !== undefined) return vaultSwapFigures(move, price, into).fee
  const quoted = move.quote && moveValue(move, price)
  const routed = moveNet(move, price)
  return quoted === undefined || routed === undefined ? undefined : quoted - routed
}

/**
 * A move's row, from the wallet's side and from Savings', as the web's `SavingsMoveRow` shows each:
 * a credit on the side the money lands, a debit on the side it leaves, and a switch between vaults
 * unsigned. A figure in a vault's shares is unknown until that vault is priced. The row also carries
 * what the web's move sheet shows: its vault, its time left, its fee, when it landed, and the web
 * wallet for a move that needs recovery.
 */
export function savingsMoveRow(
  item: MoveItem,
  prices: ReadonlyMap<string, HoldingPrice>,
  { timing, now = Date.now(), webWallet }: MoveRowContext = {},
): Pick<ActivityItem, "title" | "amount" | "label"> & {
  kind: "savingsMove"
  move: "in" | "out" | "switch"
  state: SavingsMoveState
  savings: { title: string; amount: string }
  vault: string
  eta?: string
  fee?: EngineDollars
  endedAt?: number
  recovery?: { url: string }
} {
  const { move } = item
  const price = prices.get(move.holdingId)
  const into = move.intoHoldingId === undefined ? undefined : prices.get(move.intoHoldingId)
  const switched = move.intoHoldingId !== undefined
  const status = savingsMoveStatus(move, item.state)
  const side = (perspective: SavingsAccount) => {
    const figure = switched
      ? vaultSwapFigures(move, price, into).left
      : savingsMoveFigure(move, perspective, price)
    const credit = (move.direction === "in") === (perspective === "savings")
    return {
      title: switched
        ? rowCopy.switched
        : counterparty(perspective, move.direction, vaultName(price)),
      amount:
        figure === undefined
          ? rowCopy.noFigure
          : `${switched ? "" : credit ? "+" : "-"}${usdAtomicFloor(figure)}`,
    }
  }
  const eta = status?.kind === "moving" && timing && savingsMoveEta(move, item.burn, timing, now)
  const fee = dollars(moveFee(move, price, into))
  return {
    ...side("main"),
    ...(status && { label: statusLabel(status, move) }),
    kind: "savingsMove",
    move: switched ? "switch" : move.direction,
    state: status?.kind ?? "done",
    savings: side("savings"),
    vault: move.holdingId,
    ...(eta && { eta: savingsEtaCopy(eta) }),
    ...(fee && { fee }),
    ...(move.phase === "claimed" && move.endTime !== undefined && { endedAt: move.endTime }),
    ...(status?.kind === "stranded" && webWallet && { recovery: { url: webWallet } }),
  }
}
