/** The session's doubler: one client per link, each game's state as a Query, and opening new games. */
import {
  doublerGameRecord,
  type DoublerGames,
  type Query,
  type QueryFactory,
} from "@obsidion/front-core"
import { WalletError } from "@obsidion/core/errors"
import {
  createDoublerClient,
  createDoublerGame,
  decodeDoublerInline,
  doublerClassId,
  type CreatedDoublerGame,
  type DoublerClient,
  type DoublerConfig,
  type DoublerDeps,
  type DoublerReadDeps,
  type DoublerGame,
  type DoublerGameParams,
  type DoublerSendOptions,
  type PendingFlip,
} from "@obsidion/sdk"
import type { PageLoaders } from "../../app/pageChain"
import type { OperationHandle } from "../operations/operations"

/** One read of a game: its note, its config and the flip it holds. */
export interface DoublerSnapshot {
  game: DoublerGame
  config: DoublerConfig
  pending: PendingFlip | undefined
}

/** A game this account opened, with the hash of the batch that opened it. */
export type OpenedDoublerGame = CreatedDoublerGame & { txHash: string }

export interface SessionDoubler {
  /** The game's state per full link fragment, read again while a screen shows it. */
  snapshot: Query<[fragment: string], DoublerSnapshot>
  /** The client of a full link fragment, built once per session. */
  client(fragment: string): Promise<DoublerClient>
  /** Opens a new game from the account's balance; its record is saved before the batch is sent. */
  open(game: DoublerGameParams, options: DoublerSendOptions): Promise<OpenedDoublerGame>
  /** The class this build opens games with, which a game this account opened before may predate. */
  classId: Query<[], string>
}

/** A send's hand-back to its operation: the id, and the hash saved before the node takes the tx. */
export const sendOptions = (op: OperationHandle): DoublerSendOptions => ({
  operationId: op.operationId,
  onTxHash: (txHash) => op.sent(txHash),
})

/** How often a shown game is read again: another player's flip moves it. */
const DOUBLER_POLL_MS = 10_000

export function sessionDoubler(
  query: QueryFactory,
  /** What reading a game takes; a visitor has it too. */
  read: () => Promise<DoublerReadDeps>,
  /** The account's send deps; null for a visitor, who reads games and plays none. */
  signer: (() => Promise<DoublerDeps>) | null,
  games: DoublerGames | null,
  now: () => number,
  fakes?: Partial<Pick<PageLoaders, "doublerClient" | "doublerOpen">>,
): SessionDoubler {
  const clients = new Map<string, Promise<DoublerClient>>()
  const signed = () => {
    if (!signer) throw new WalletError("wallet.notReady", "opening a game needs an account")
    return signer()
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
  return {
    client,
    open: async (game, options) => {
      const keep = (created: CreatedDoublerGame) => save(created, options.operationId)
      if (fakes?.doublerOpen) return fakes.doublerOpen(game, keep, options)
      return createDoublerGame(await signed(), game, keep, options)
    },
    snapshot: query<[fragment: string], DoublerSnapshot>("doublerGame", {
      load: async (fragment) => {
        const doubler = await client(fragment)
        const [game, config, pending] = await Promise.all([
          doubler.game(),
          doubler.config(),
          doubler.pending(),
        ])
        return { game, config, pending }
      },
      poll: DOUBLER_POLL_MS,
      stale: DOUBLER_POLL_MS,
    }),
    classId: query<[], string>("doublerClassId", {
      load: async () => (await doublerClassId()).toString(),
    }),
  }
}
