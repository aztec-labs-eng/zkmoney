/**
 * The session's Long shot: one client per link, each game's state and each round's draw as Queries, opening new games,
 * and this account's bets followed to the moment their round is published, where a win's claim starts.
 */
import {
  bestEffort,
  longShotGameRecord,
  type LongShotGames,
  type LongShotPayload,
  type Operations,
  type Prover,
  type Query,
  type QueryFactory,
  type ReadonlyStore,
} from "@obsidion/front-core"
import { WalletError } from "@obsidion/core/errors"
import {
  createLongShotClient,
  createLongShotGame,
  decodeLongShotInline,
  encodeLongShotInline,
  longShotClassId,
  longShotWins,
  revealLongShotDraw,
  type CreatedLongShotGame,
  type LongShotClient,
  type LongShotConfig,
  type LongShotDeps,
  type LongShotGame,
  type LongShotGameParams,
  type LongShotPastBet,
  type LongShotReadDeps,
  type LongShotSendOptions,
  type PendingLongShot,
} from "@obsidion/sdk"
import type { PageLoaders } from "../../app/pageChain"
import { fmt } from "../../lib/fmt"
import { runListedOperation, type OperationHandle } from "../operations/operations"
import { longShotAmount } from "./longShot"
import copy from "./longShot.copy"

/** One read of a game: its note, its config and the bet it holds. */
export interface LongShotSnapshot {
  game: LongShotGame
  config: LongShotConfig
  pending: PendingLongShot | undefined
}

/** A game this account opened, with the hash of the batch that opened it. */
export type OpenedLongShotGame = CreatedLongShotGame & { txHash: string }

/** This account's bet, followed until its round is published. */
export interface FollowedShot {
  bet: bigint
  pot: bigint
  stake: bigint
  round: bigint
  /** When the round is published, ms. */
  at: number
  /** What a win pays the main account. */
  payout: bigint
}

export interface SessionLongShot {
  /** The game's state per full link fragment, read again while a screen shows it. */
  snapshot: Query<[fragment: string], LongShotSnapshot>
  /** The game's settled bets, newest first, per fragment and settled bet count: a new count reads them again. */
  history: Query<[fragment: string, bets: string], LongShotPastBet[]>
  /** The draw a drand round makes, from its verified beacon; a backoff retries until it is published. */
  reveal: Query<[round: string], bigint>
  /** The client of a full link fragment, built once per session. */
  client(fragment: string): Promise<LongShotClient>
  /**
   * Opens a new game from the account's balance under `op`. Its record and its row are saved before the batch is
   * sent, once the game's link is drawn.
   */
  open(game: LongShotGameParams, op: LongShotOperation): Promise<OpenedLongShotGame>
  /** What a Long shot operation's row shows; refused for a visitor. */
  payload(
    fragment: string,
    amount: bigint,
    bet?: { bet: bigint; pot: bigint },
  ): Promise<LongShotPayload>
  /**
   * Follows this account's bet in `fragment` until its round is published. At that moment its draw is read, its row
   * learns how it landed, and a win's claim starts (one batch that settles the bet and pays the main account), whether
   * or not a screen still shows it. A loss sends nothing: the next bet's batch settles it.
   */
  follow(fragment: string, shot: FollowedShot): void
  /** The class this build opens games with, which a game this account opened before may predate. */
  classId: Query<[], string>
}

/** What a Long shot send uses of its operation. */
export type LongShotOperation = Pick<OperationHandle, "operationId" | "sent" | "transfer">

/** A send's hand-back to its operation: the id, and the hash saved before the node takes the tx. */
export const sendOptions = (
  op: Pick<OperationHandle, "operationId" | "sent">,
): LongShotSendOptions => ({
  operationId: op.operationId,
  onTxHash: (txHash) => op.sent(txHash),
})

/** How often a shown game is read again: another player's bet moves it. */
const LONG_SHOT_POLL_MS = 10_000
/** How a reveal asked for before the relay has the round retries. */
const REVEAL_RETRY = { baseMs: 1_000, maxMs: 10_000 }

/** What this account's Long shot operations run on: null for a visitor. */
export interface LongShotOperator {
  operations: Operations
  prover: Pick<Prover, "runBackground">
  /** The row's network and token, as the account's sends file them. */
  rowBase(): Promise<Pick<LongShotPayload, "networkId" | "token">>
}

export interface SessionLongShotDeps {
  query: QueryFactory
  /** What reading a game takes; a visitor has it too. */
  read: () => Promise<LongShotReadDeps>
  /** The account's send deps; null for a visitor, who reads games and plays none. */
  signer: (() => Promise<LongShotDeps>) | null
  operator: LongShotOperator | null
  games: LongShotGames | null
  /** The page's wall time, ms. */
  now: () => number
  /** The page's seconds clock: a followed bet's round is out when it passes the round's time. */
  seconds: ReadonlyStore<number>
  fakes?: Partial<Pick<PageLoaders, "longShotClient" | "longShotOpen" | "longShotReveal">>
}

export function sessionLongShot({
  query,
  read,
  signer,
  operator,
  games,
  now,
  seconds,
  fakes,
}: SessionLongShotDeps): SessionLongShot {
  const clients = new Map<string, Promise<LongShotClient>>()
  const followed = new Map<string, FollowedShot & { fragment: string }>()
  /** Bets whose round was published: the screen follows them again each second, and they never land twice. */
  const landed = new Set<string>()
  let stopClock: (() => void) | undefined
  const signed = () => {
    if (!signer) throw new WalletError("wallet.notReady", "opening a game needs an account")
    return signer()
  }
  const operating = () => {
    if (!operator) throw new WalletError("wallet.notReady", "a visitor runs no Long shot operation")
    return operator
  }
  const client = (fragment: string) => {
    let held = clients.get(fragment)
    if (!held) {
      const link = decodeLongShotInline(fragment)
      held = fakes?.longShotClient
        ? Promise.resolve(fakes.longShotClient(link))
        : read().then((d) => createLongShotClient(d, link, signer ?? undefined))
      // A failed build is built again on the next read.
      held.catch(() => clients.delete(fragment))
      clients.set(fragment, held)
    }
    return held
  }
  const save = async (created: CreatedLongShotGame, operationId: string | undefined) => {
    if (!games) throw new WalletError("wallet.notReady", "a visitor keeps no games")
    await games.put(longShotGameRecord(created, now(), operationId))
  }
  const payload: SessionLongShot["payload"] = async (fragment, amount, bet) => ({
    ...(await operating().rowBase()),
    amountAtomic: amount.toString(),
    game: fragment,
    ...(bet && { bet: bet.bet.toString(), pot: bet.pot.toString() }),
  })
  const reveal = query<[round: string], bigint>("longShotReveal", {
    load: (round) => (fakes?.longShotReveal ?? revealLongShotDraw)(BigInt(round)),
    final: () => true,
    retry: REVEAL_RETRY,
  })
  /** Holds a round's reveal subscribed until it lands, so its backoff runs with no screen open, then hands it on. */
  const revealed = (round: bigint, then: (draw: bigint) => void) => {
    const entry = reveal(String(round))
    const landed = () => {
      const s = entry.get()
      if (s.status !== "ready") return false
      then(s.value)
      return true
    }
    if (landed()) return
    const off = entry.subscribe(() => {
      if (landed()) off()
    })
  }
  /** The bet's row learns how it landed. */
  const recordLanding = async (fragment: string, bet: bigint, won: boolean) => {
    const { operations } = operating()
    const row = operations.view
      .get()
      .records.find(
        (r) =>
          r.kind === "longshot-bet" && r.payload.game === fragment && r.payload.bet === String(bet),
      )
    if (row) await operations.apply(row.operationId, { type: "shotLanded", won })
  }
  /** A win's claim: one listed operation the winner pays, proving on the background reservation. */
  const claim = async (f: FollowedShot & { fragment: string }) => {
    const { operations, prover } = operating()
    await runListedOperation(
      { operations },
      {
        operationId: crypto.randomUUID(),
        flow: "longshot-claim",
        summary: fmt(copy.claimSummary, { amount: longShotAmount(f.payout) }),
        kind: "longshot-claim",
        payload: await payload(f.fragment, f.payout),
      },
      (op) => prover.runBackground(async () => (await client(f.fragment)).settle(sendOptions(op))),
    )
  }
  const due = () => {
    const t = now()
    for (const [key, f] of followed) {
      if (t < f.at) continue
      followed.delete(key)
      landed.add(key)
      revealed(f.round, (draw) => {
        const won = longShotWins(draw, f.pot, f.stake)
        void bestEffort("unknown", recordLanding(f.fragment, f.bet, won))
        if (won) void bestEffort("unknown", claim(f))
      })
    }
    if (followed.size === 0) {
      stopClock?.()
      stopClock = undefined
    }
  }
  return {
    client,
    reveal,
    payload,
    open: async (game, op) => {
      const options = sendOptions(op)
      const keep = async (created: CreatedLongShotGame) => {
        await save(created, op.operationId)
        const row = await payload(encodeLongShotInline(created.link), game.treasury)
        await op.transfer({ kind: "longshot-open", payload: row })
      }
      if (fakes?.longShotOpen) return fakes.longShotOpen(game, keep, options)
      return createLongShotGame(await signed(), game, keep, options)
    },
    follow(fragment, shot) {
      if (!operator) return
      const key = `${fragment}:${shot.bet}`
      if (followed.has(key) || landed.has(key)) return
      followed.set(key, { ...shot, fragment })
      stopClock ??= seconds.subscribe(due)
      due()
    },
    snapshot: query<[fragment: string], LongShotSnapshot>("longShotGame", {
      load: async (fragment) => {
        const longShot = await client(fragment)
        const [game, config, pending] = await Promise.all([
          longShot.game(),
          longShot.config(),
          longShot.pending(),
        ])
        return { game, config, pending }
      },
      poll: LONG_SHOT_POLL_MS,
      stale: LONG_SHOT_POLL_MS,
    }),
    history: query<[fragment: string, bets: string], LongShotPastBet[]>("longShotHistory", {
      load: async (fragment) => (await client(fragment)).history(),
      final: () => true,
    }),
    classId: query<[], string>("longShotClassId", {
      load: async () => (await longShotClassId()).toString(),
    }),
  }
}
