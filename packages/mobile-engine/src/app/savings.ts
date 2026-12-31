// The account's Savings: the shared moves and Savings line in the Session, as the app reads them.
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { bestEffort } from "@obsidion/core/errors"
import type { DeploymentHoldings } from "@obsidion/core/oxide"
import {
  derived,
  isMoveSettled,
  landsIn,
  memoryStore,
  moveNet,
  moveQuotes,
  moveNowEta,
  moveValue,
  openMoves,
  replayMoves,
  savingsLine,
  savingsLookup,
  savingsMoveEta,
  savingsMoveStatus,
  selectHoldingPrices,
  selectHoldingRows,
  selectInvestTokens,
  selectOfferedRate,
  selectSavingsEstimate,
  selectSavingsListed,
  selectSavingsRate,
  selectSavingsTokens,
  settleMoves,
  vaultSwapFigures,
  type Arriving,
  type BalanceStore,
  type Database,
  type FeedContext,
  type HoldingPrice,
  type Milestones,
  type MoveItem,
  type MoveRecord,
  type QueryState,
  type ReadonlyStore,
  type SavingsAccount,
  type SavingsLine,
  type SavingsMoveTiming,
  type SavingsPriceRead,
  type Service,
  type Task,
  type TransferScan,
} from "@obsidion/front-core/headless"
import type { HoldingWords } from "@obsidion/config-client"
import type { ObsidionAccount, TokenService } from "@obsidion/sdk"
import { selectFigure } from "@obsidion/wallet-features/balanceFigure"
import { apyPercent } from "@obsidion/wallet-features/flows/savings/apyPercent"
import { movePrices } from "@obsidion/wallet-features/flows/savings/movePrice"
import { movesPorts, type MovesSession } from "@obsidion/wallet-features/flows/savings/movesSession"
import { savingsMoveRow as moveRow } from "@obsidion/wallet-features/flows/savings/savingsMoveRow"
import { etaPhrase, savingsEtaCopy } from "@obsidion/wallet-features/savings/savingsEta"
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
 * adds each holding's shares and each investing asset's units to the balance scan, and the quotes
 * a move is priced on.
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
    activeSince: () => page.activeSince.get(),
    ports,
  }
  const moves = openMoves(movesDeps)
  const settle = settleMoves({ ...movesDeps, refreshBalance: () => scan.refreshBalance() })
  const passed = memoryStore(false)
  const replay = replayMoves({
    ...movesDeps,
    milestones: {
      // Marked only once a pass read every rail, while the milestone's own wait also ends on a
      // timeout. A pass that met a burn the node has not indexed marks it too, so that move can
      // still be missing. `replayed` waits for such a burn, but also for a landed burn of an ended
      // move no vault here owns, which no pass reads: that would hold Savings loading for good.
      mark(milestone) {
        session.milestones.mark(milestone)
        if (milestone === "movesReplayed") passed.set(true)
      },
    },
    settle,
  })
  dropSavedWait(session.db, replay.task)
  const lookup = savingsLookup({
    wallet: session.wallet,
    account,
    scan,
    lookup: async (_wallet, account) => {
      const [{ holdings }, spots] = await Promise.all([
        page.chain.holdings.read(),
        page.chain.spotHoldings.read(),
      ])
      const tokens = new Map(
        [...holdings, ...spots].map((h) => [h.held.l2Token.toLowerCase(), h.held]),
      )
      return [...tokens.values()].map((held) => async () => ({
        tokenService: await l2TokenService(page, account, held.l2Token),
      }))
    },
  })
  const moveQuote = moveQuotes(page.query, ports)
  const line = savingsLine(session, account, balanceStore)
  const readBack = derived([passed.readonly, session.moves.view] as const, (passed, { records }) =>
    passed ? records : undefined,
  )
  return {
    moves,
    line,
    moveQuote,
    // The app offers no switch between vaults, so no swap is priced.
    movePrice: movePrices(page.query, { moveQuote, vaultSwapQuote: null }),
    tasks: [lookup, settle, replay.task],
    /** Whether the moves replayed, which a key's re-root waits on. */
    replayed: replay.replayed,
    /** The account's moves, once this session read them back from the chain. */
    readBack,
    /** Whether Savings holds every move read back from the chain. */
    movesRead: derived(
      [readBack, line] as const,
      (moves, { sharesReadAt }) => !!moves && movesLanded(moves, sharesReadAt),
    ),
    close() {
      ports.close()
      moves.close()
    },
  }
}

/**
 * Drops the wait a failed run of `task` saved in `db`, so the task runs again each time the app
 * opens. The wait outlives a restart, and lasts up to an hour for Savings' rebuild and five minutes
 * for the deposits, so an app opened during it would hold the balance loading until it ends. The key
 * is the runtime's own, which reads it as it starts: call this first.
 */
export function dropSavedWait(db: Pick<Database, "write">, { name }: Task) {
  void bestEffort(
    "unknown",
    db.write(async (w) => w.remove(`runtime/backoff/${name}`)),
  )
}

/** A move as the figures it lands in read it. */
export type RebuiltMove = Pick<
  MoveRecord,
  "replayedFrom" | "direction" | "holdingId" | "intoHoldingId" | "phase" | "endTime"
>

/** Whether a figure read at `readAt` holds what `move` brought: it has ended, and was claimed before. */
const landed = (move: RebuiltMove, readAt: number) =>
  isMoveSettled(move) && (move.phase !== "claimed" || readAt >= (move.endTime ?? 0))

/**
 * Whether the Wallet's balance, read at `readAt`, holds every rebuilt move out of Savings whose
 * money came back. Another device may have claimed it, and this phone's private data lacks it until
 * this one does. As far as Ethereum has been searched, a `burned` move's money is not back on any
 * device, and it may never be, so it holds nothing up.
 */
export const movesBackLanded = (moves: readonly RebuiltMove[], readAt: number): boolean =>
  moves.every(
    (move) =>
      move.replayedFrom === undefined ||
      landsIn(move) !== undefined ||
      move.phase === "burned" ||
      landed(move, readAt),
  )

/**
 * Whether Savings' shares hold every rebuilt move into a vault: it has ended, and the vault's shares
 * were read after its claim. Until then the shared feed counts a rebuilt move nowhere, since another
 * device may have claimed it already. A vault with no read holds nothing back: a listed one's line
 * already does, and the deployment may no longer have it.
 */
export const movesLanded = (
  moves: readonly RebuiltMove[],
  sharesReadAt: ReadonlyMap<string, number>,
): boolean =>
  moves.every((move) => {
    const holding = landsIn(move)
    if (move.replayedFrom === undefined || holding === undefined) return true
    return landed(move, sharesReadAt.get(holding) ?? Infinity)
  })

/** What the activity's feed reads of Savings, as the web's `useFeed` gives it. */
export type SavingsFeedContext = Pick<
  FeedContext,
  "balanceReadAt" | "holdingPrices" | "savingsTokens" | "investTokens" | "savingsUnknown"
>

/**
 * What the feed needs to place Savings' money: each holding's price, when Main and each holding's
 * shares were last read, the holding a deposit on a holding's token lands in, and the investing
 * assets' tokens, whose deposits credit no dollar balance.
 */
export function savingsFeedContext(
  holdings: ReadonlyStore<Parameters<typeof selectSavingsTokens>[0]>,
  spots: ReadonlyStore<Parameters<typeof selectInvestTokens>[0]>,
  prices: ReadonlyStore<QueryState<readonly SavingsPriceRead[]>>,
  line: ReadonlyStore<SavingsLine>,
  mainReadAt: ReadonlyStore<number | undefined>,
  listed: readonly string[] | undefined,
): ReadonlyStore<SavingsFeedContext> {
  return derived(
    [holdings, spots, prices, line, mainReadAt] as const,
    (deployment, assets, read, { sharesReadAt }, main): SavingsFeedContext => {
      const savingsTokens = selectSavingsTokens(deployment, listed)
      const investTokens = selectInvestTokens(assets)
      return {
        balanceReadAt: { ...(main !== undefined && { main }), holdings: sharesReadAt },
        holdingPrices: selectHoldingPrices(deployment, read),
        ...(savingsTokens && { savingsTokens }),
        ...(investTokens && { investTokens }),
        ...((!savingsTokens || !investTokens) && { savingsUnknown: true }),
      }
    },
  )
}

const dollars = (atomic: bigint | undefined): EngineDollars | undefined =>
  atomic === undefined ? undefined : { atomic: atomic.toString(), decimals: DEFAULT_DECIMALS }

/** Whether the balance store holds any line's shares, this session's or an earlier one's. */
const sharesStored = ({ lines }: SavingsLine) => lines.some(({ shares }) => shares !== undefined)

/** Whether every line's shares were read after `sessionStart`, not only stored before it. */
const sharesReadSince = ({ lines, sharesReadAt }: SavingsLine, sessionStart: number) =>
  lines.every(({ line }) => (sharesReadAt.get(line.id) ?? 0) > sessionStart)

/**
 * The ids of the deployment's holdings once they are read, while the wallet lists none of them.
 * Undefined otherwise. Savings is then empty unless the account already holds one.
 */
export const unlistedHoldings = (
  holdings: ReadonlyStore<QueryState<DeploymentHoldings>>,
  listed: readonly string[] | undefined,
): ReadonlyStore<readonly string[] | undefined> =>
  derived([holdings], (read) =>
    read.status === "ready" && !selectSavingsListed(read, listed)
      ? read.value.holdings.map(({ id }) => id)
      : undefined,
  )

/**
 * The account's Savings as the web's Savings view reads it: shown once a balance read is in, its
 * figure as last read plus what is on its way in, the rates, and each vault in the profile's words,
 * as the web's Vault details shows them. `firstBalance` holds once this session's first balance is
 * read. Shares an earlier session stored show Savings before it, so Savings keeps its place while
 * the app syncs on open, as the Wallet's stored balance does. It is complete once every line's
 * shares are read after `sessionStart`, which the first balance read does not do: Savings' shares
 * join the reads after it. With `unlisted` ({@link unlistedHoldings}), it is also complete at $0
 * once this session reads the account's shares of each and it holds none, so the app shows Savings
 * empty instead of loading. While `syncing`, the boot sync can still claim shares a fresh device
 * lacks, so Savings is incomplete and a zero is left out, as wallet-features' `selectFigure` has
 * it. That sync also ends on a timeout: until `movesRead`, a move may still be missing, so the view
 * is `rebuilding` and leaves out a zero too. `moveEta` is how long a move confirmed now takes, in
 * the web's words.
 */
export function selectSavingsView(
  line: SavingsLine,
  arriving: Pick<Arriving, "savings" | "savingsInto" | "vaultSwapping">,
  read: { firstBalance: boolean; syncing: boolean; sessionStart: number; movesRead: boolean },
  words: Readonly<Record<string, HoldingWords>>,
  moveEta?: string,
  unlisted?: readonly string[],
): EngineSavings {
  const { value, earned } = selectSavingsEstimate(line, false, 0)
  const rate = selectSavingsRate(line, arriving.savingsInto)
  const offered = selectOfferedRate(line)
  const none =
    !!unlisted &&
    line.lines.length === 0 &&
    unlisted.every((id) => (line.sharesReadAt.get(id) ?? 0) > read.sessionStart)
  const total = none ? 0n : value
  const readThisSession = (line.hydrated && sharesReadSince(line, read.sessionStart)) || none
  const canRise = read.syncing || !read.movesRead
  const known = (atomic: bigint | undefined) =>
    dollars(selectFigure(atomic, { syncing: canRise, readThisSession }).value)
  const balance = known(total === undefined ? undefined : total + arriving.savings)
  const coming = dollars(arriving.savings > 0n ? arriving.savings : undefined)
  const earnedSoFar = known(earned)
  return {
    shown: selectSavingsShown(line, read.firstBalance || sharesStored(line)),
    complete: !read.syncing && readThisSession,
    ...(!read.movesRead && { rebuilding: true as const }),
    ...(balance && { balance }),
    ...(coming && { arriving: coming }),
    ...(earnedSoFar && { earned: earnedSoFar }),
    ...(rate !== undefined && { rate: rate.toString(), rateText: apyPercent(rate) }),
    ...(offered !== undefined && { offered: offered.toString(), offeredText: apyPercent(offered) }),
    ...(moveEta !== undefined && { moveEta }),
    lines: selectHoldingRows(line, words, arriving.vaultSwapping).map((row) => {
      const name = row.words?.rateName ?? row.symbol
      const worth = known(row.value)
      return {
        id: row.id,
        ...(name !== undefined && { name }),
        ...(row.words && { provider: row.words.provider }),
        ...(row.rate !== undefined && {
          rate: row.rate.toString(),
          rateText: apyPercent(row.rate),
        }),
        ...(worth && { balance: worth }),
        ...(row.symbol !== undefined && { symbol: row.symbol }),
        open: !row.exitOnly && row.words !== undefined,
        ...(row.isNew && { isNew: true as const }),
        ...(row.held && { held: true as const }),
        terms: row.words?.terms ?? [],
        ...(row.words && {
          yieldFrom: row.words.yieldFrom,
          moveBack: row.words.moveBack,
          risk: row.words.risk,
        }),
      }
    }),
  }
}

/**
 * How long a move confirmed at `now` takes, door to door, as the web's Vault details words it after
 * Move back: "about 40 min". None until the rollup's timing is read.
 */
function selectMoveEta(timing: QueryState<SavingsMoveTiming>, now: number): string | undefined {
  const eta = timing.status === "ready" ? moveNowEta(timing.value, now) : undefined
  return eta && etaPhrase(eta.seconds)
}

/**
 * The Savings view's Store. With no shares stored it holds back `shown` until the account's first
 * balance is read, and it holds back `complete` until the boot sync ends and this session, from
 * `sessionStart`, reads every line's shares. `movesRead` holds once Savings holds the moves read
 * back from the chain. `moveTiming` and `clock` time a move confirmed now, which each vault's Move
 * back names.
 */
export function openSavings(
  milestones: Pick<Milestones, "after" | "sync">,
  line: ReadonlyStore<SavingsLine>,
  arriving: ReadonlyStore<Arriving>,
  words: Readonly<Record<string, HoldingWords>>,
  moveTiming: ReadonlyStore<QueryState<SavingsMoveTiming>>,
  clock: ReadonlyStore<number>,
  sessionStart: number,
  unlisted: ReadonlyStore<readonly string[] | undefined>,
  movesRead: ReadonlyStore<boolean>,
): { view: ReadonlyStore<EngineSavings>; close(): void } {
  const firstBalance = memoryStore(false)
  const closed = new AbortController()
  void milestones.after({ firstBalance: true }, closed.signal).then((read) => {
    if (read) firstBalance.set(true)
  })
  const bootSyncing = derived([milestones.sync], (sync) => sync.syncing)
  const moveEta = derived([moveTiming, clock] as const, selectMoveEta)
  return {
    view: derived(
      [line, arriving, firstBalance.readonly, bootSyncing, moveEta, unlisted, movesRead] as const,
      (savings, coming, first, syncing, eta, ids, movesRead) =>
        selectSavingsView(
          savings,
          coming,
          { firstBalance: first, syncing, sessionStart, movesRead },
          words,
          eta,
          ids,
        ),
    ),
    close: () => closed.abort(),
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
 * A move's row, from the wallet's side and from Savings', each as wallet-features' `savingsMoveRow`
 * words it for the web: a credit on the side the money lands, a debit on the side it leaves, and a
 * switch between vaults unsigned. A figure in a vault's shares is unknown until that vault is priced.
 * The row also carries what the web's move sheet shows: its vault, its time left, its fee, when it
 * landed, and the web wallet for a move that needs recovery.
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
  const { move, state } = item
  const price = prices.get(move.holdingId)
  const into = move.intoHoldingId === undefined ? undefined : prices.get(move.intoHoldingId)
  const status = savingsMoveStatus(move, state)
  const side = (perspective: SavingsAccount) =>
    moveRow({ move, state, perspective, price, ...(into && { into }) })
  const main = side("main")
  const savings = side("savings")
  const eta = status?.kind === "moving" && timing && savingsMoveEta(move, item.burn, timing, now)
  const fee = dollars(moveFee(move, price, into))
  return {
    title: main.title,
    amount: main.amount,
    ...(main.status && { label: main.status }),
    kind: "savingsMove",
    move: move.intoHoldingId === undefined ? move.direction : "switch",
    state: status?.kind ?? "done",
    savings: { title: savings.title, amount: savings.amount },
    vault: move.holdingId,
    ...(eta && { eta: savingsEtaCopy(eta) }),
    ...(fee && { fee }),
    ...(move.phase === "claimed" && move.endTime !== undefined && { endedAt: move.endTime }),
    ...(status?.kind === "stranded" && webWallet && { recovery: { url: webWallet } }),
  }
}
