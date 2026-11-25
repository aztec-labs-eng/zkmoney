/**
 * The session's doubler: one client per link, each game's state and each round's side as Queries, opening new games,
 * and this account's flips followed to the moment their round is published, where a win's claim starts.
 */
import {
  bestEffort,
  doublerGameRecord,
  type DoublerGames,
  type DoublerPayload,
  type Operations,
  type Prover,
  type Query,
  type QueryFactory,
  type ReadonlyStore,
} from "@obsidion/front-core"
import { WalletError } from "@obsidion/core/errors"
import {
  createDoublerClient,
  createDoublerGame,
  decodeDoublerInline,
  doublerClassId,
  encodeDoublerInline,
  revealRound,
  type CreatedDoublerGame,
  type DoublerClient,
  type DoublerConfig,
  type DoublerDeps,
  type DoublerReadDeps,
  type DoublerGame,
  type DoublerGameParams,
  type DoublerPastFlip,
  type DoublerVariant,
  type DoublerSendOptions,
  type PendingFlip,
} from "@obsidion/sdk"
import type { PageLoaders } from "@obsidion/wallet-features/flows/pageChain"
import {
  runListedOperation,
  type OperationHandle,
} from "@obsidion/wallet-features/operations/operations"
import type { FlowCancelled } from "@obsidion/wallet-features/operations/operations"
import { doublerAmount } from "./doubler"
import copy from "./doubler.copy"
import { fmt } from "../../lib/fmt"

/** One read of a game: its note, its config and the flip it holds. */
export interface DoublerSnapshot {
  game: DoublerGame
  config: DoublerConfig
  pending: PendingFlip | undefined
  /** On a "pot" game: one of this account's bet addresses holds the pot. Always false for a visitor. */
  holding: boolean
  /** The most the game's token moves in one transfer; undefined where it is not known. */
  maxTransfer: bigint | undefined
  /** The chain's clock at this read, ms: the game's deadlines run on it, not on the page's. */
  chainNow: number
}

/** A game this account opened, with the hash of the batch that opened it. */
export type OpenedDoublerGame = CreatedDoublerGame & { txHash: string }

/** This account's flip, followed until its round is published. */
export interface FollowedFlip {
  flip: bigint
  heads: boolean
  round: bigint
  /** When the round is published, ms. */
  at: number
  /** What a win pays the main account. */
  payout: bigint
  /** A classic game's win is claimed at once; a "pot" game's winner holds the pot, and nothing is sent. */
  claim: boolean
}

export interface SessionDoubler {
  /** The game's state per full link fragment, read again while a screen shows it. */
  snapshot: Query<[fragment: string], DoublerSnapshot>
  /** The game's settled flips, newest first, per fragment and settled flip count: a new count reads them again. */
  history: Query<[fragment: string, flips: string], DoublerPastFlip[]>
  /** The side a drand round lands a flip on, from its verified beacon; a backoff retries until it is published. */
  reveal: Query<[round: string], boolean>
  /** The client of a full link fragment, built once per session. */
  client(fragment: string): Promise<DoublerClient>
  /**
   * Opens a new game from the account's balance under `op`. Its record and its row are saved before the batch is
   * sent, once the game's link is drawn.
   */
  open(game: DoublerGameParams, op: DoublerOperation): Promise<OpenedDoublerGame>
  /** What a doubler operation's row shows; refused for a visitor. */
  payload(
    fragment: string,
    amount: bigint,
    bet?: { flip: bigint; heads: boolean },
  ): Promise<DoublerPayload>
  /**
   * Follows this account's flip in `fragment` until its round is published. At that moment its side is read, its bet's
   * row learns how it landed, and a win's claim starts (one batch that settles the flip and pays the main account),
   * whether or not a screen still shows it. A loss sends nothing: the next bet's batch settles it.
   */
  follow(fragment: string, flip: FollowedFlip): void
  /** The class this build opens games with, which a game this account opened before may predate. */
  classId: Query<[variant: DoublerVariant], string>
}

/** What a doubler send uses of its operation. */
export type DoublerOperation = Pick<OperationHandle, "operationId" | "sent" | "transfer">

/** A send's hand-back to its operation: the id, and the hash saved before the node takes the tx. */
export const sendOptions = (
  op: Pick<OperationHandle, "operationId" | "sent">,
): DoublerSendOptions => ({
  operationId: op.operationId,
  onTxHash: (txHash) => op.sent(txHash),
})

/** How often a shown game is read again: another player's flip moves it. */
const DOUBLER_POLL_MS = 10_000
/** How a reveal asked for before the relay has the round retries. */
const REVEAL_RETRY = { baseMs: 1_000, maxMs: 10_000 }

/** What this account's doubler operations run on: null for a visitor. */
export interface DoublerOperator {
  operations: Operations
  prover: Prover
  /** Whether a failed run is the user's own cancel. */
  cancelled: FlowCancelled
  /** The row's network and token, as the account's sends file them. */
  rowBase(): Promise<Pick<DoublerPayload, "networkId" | "token">>
}

export interface SessionDoublerDeps {
  query: QueryFactory
  /** What reading a game takes; a visitor has it too. */
  read: () => Promise<DoublerReadDeps>
  /** The account's send deps; null for a visitor, who reads games and plays none. */
  signer: (() => Promise<DoublerDeps>) | null
  operator: DoublerOperator | null
  games: DoublerGames | null
  /** The page's wall time, ms. */
  now: () => number
  /** The page's seconds clock: a followed flip's round is out when it passes the round's time. */
  seconds: ReadonlyStore<number>
  fakes?: Partial<Pick<PageLoaders, "doublerClient" | "doublerOpen" | "doublerReveal">>
}

export function sessionDoubler({
  query,
  read,
  signer,
  operator,
  games,
  now,
  seconds,
  fakes,
}: SessionDoublerDeps): SessionDoubler {
  const clients = new Map<string, Promise<DoublerClient>>()
  const followed = new Map<string, FollowedFlip & { fragment: string }>()
  /** Flips whose round was published: the screen follows them again each second, and they never land twice. */
  const landed = new Set<string>()
  let stopClock: (() => void) | undefined
  const signed = () => {
    if (!signer) throw new WalletError("wallet.notReady", "opening a game needs an account")
    return signer()
  }
  const operating = () => {
    if (!operator) throw new WalletError("wallet.notReady", "a visitor runs no doubler operation")
    return operator
  }
  const client = (fragment: string) => {
    let held = clients.get(fragment)
    if (!held) {
      const link = decodeDoublerInline(fragment)
      held = fakes?.doublerClient
        ? Promise.resolve(fakes.doublerClient(link))
        : read().then((d) => createDoublerClient(d, link, signer ?? undefined))
      // A failed build is built again on the next read.
      held.catch(() => clients.delete(fragment))
      clients.set(fragment, held)
    }
    return held
  }
  const save = async (created: CreatedDoublerGame, operationId: string | undefined) => {
    if (!games) throw new WalletError("wallet.notReady", "a visitor keeps no games")
    await games.put(doublerGameRecord(created, now(), operationId))
  }
  const payload: SessionDoubler["payload"] = async (fragment, amount, bet) => ({
    ...(await operating().rowBase()),
    amountAtomic: amount.toString(),
    game: fragment,
    ...(bet && { flip: bet.flip.toString(), heads: bet.heads }),
  })
  const reveal = query<[round: string], boolean>("doublerReveal", {
    load: (round) => (fakes?.doublerReveal ?? revealRound)(BigInt(round)),
    final: () => true,
    retry: REVEAL_RETRY,
  })
  /** Holds a round's reveal subscribed until it lands, so its backoff runs with no screen open, then hands it on. */
  const revealed = (round: bigint, then: (heads: boolean) => void) => {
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
  const recordLanding = async (fragment: string, flip: bigint, won: boolean) => {
    const { operations } = operating()
    const bet = operations.view
      .get()
      .records.find(
        (r) =>
          r.kind === "doubler-bet" &&
          r.payload.game === fragment &&
          r.payload.flip === String(flip),
      )
    if (bet) await operations.apply(bet.operationId, { type: "flipLanded", won })
  }
  /** A win's claim: one listed operation the winner pays, proving on the background reservation. */
  const claim = async (f: FollowedFlip & { fragment: string }) => {
    const { operations, prover, cancelled } = operating()
    await runListedOperation(
      { operations, page: { prover, now } },
      cancelled,
      {
        operationId: crypto.randomUUID(),
        flow: "doubler-claim",
        summary: fmt(copy.claimSummary, { amount: doublerAmount(f.payout) }),
        kind: "doubler-claim",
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
      revealed(f.round, (heads) => {
        const won = heads === f.heads
        void bestEffort("unknown", recordLanding(f.fragment, f.flip, won))
        if (won && f.claim) void bestEffort("unknown", claim(f))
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
      const keep = async (created: CreatedDoublerGame) => {
        await save(created, op.operationId)
        const row = await payload(encodeDoublerInline(created.link), game.treasury)
        await op.transfer({ kind: "doubler-open", payload: row })
      }
      if (fakes?.doublerOpen) return fakes.doublerOpen(game, keep, options)
      return createDoublerGame(await signed(), game, keep, options)
    },
    follow(fragment, flip) {
      if (!operator) return
      const key = `${fragment}:${flip.flip}`
      if (followed.has(key) || landed.has(key)) return
      followed.set(key, { ...flip, fragment })
      stopClock ??= seconds.subscribe(due)
      due()
    },
    snapshot: query<[fragment: string], DoublerSnapshot>("doublerGame", {
      load: async (fragment) => {
        const doubler = await client(fragment)
        const [game, config, pending, maxTransfer, chainTime] = await Promise.all([
          doubler.game(),
          doubler.config(),
          doubler.pending(),
          doubler.maxTransfer(),
          doubler.chainTime(),
        ])
        const holding = config.variant === "pot" && signer !== null && (await doubler.holding())
        return { game, config, pending, holding, maxTransfer, chainNow: Number(chainTime) * 1000 }
      },
      poll: DOUBLER_POLL_MS,
    }),
    history: query<[fragment: string, flips: string], DoublerPastFlip[]>("doublerHistory", {
      load: async (fragment) => (await client(fragment)).history(),
      final: () => true,
    }),
    classId: query<[variant: DoublerVariant], string>("doublerClassId", {
      load: async (variant) => (await doublerClassId(variant)).toString(),
    }),
  }
}

declare module "@obsidion/front-core" {
  interface SessionParts {
    /** Each doubler link's client and game, and opening new games; a visitor cannot play. */
    doubler: SessionDoubler
    /** The doubler games this account opened; a visitor opens none. */
    doublerGames: DoublerGames | null
  }
}
