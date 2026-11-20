/**
 * The session's hot potato: one client per link, each game's state and grabs as Queries, and opening new games. Built
 * like the doubler's (doublerReads.ts) and run on the same sends.
 */
import {
  doublerGameRecord,
  type HotPotatoGames,
  type Query,
  type QueryFactory,
} from "@obsidion/front-core"
import { WalletError } from "@obsidion/core/errors"
import {
  createHotPotatoClient,
  createHotPotatoGame,
  decodeHotPotatoInline,
  hotPotatoClassId,
  type CreatedHotPotatoGame,
  type HotPotatoClient,
  type HotPotatoDeps,
  type HotPotatoParams,
  type HotPotatoReadDeps,
  type HotPotatoState,
  type PastGrab,
} from "@obsidion/sdk"
import type { PageLoaders } from "../../app/pageChain"
import type { OperationHandle } from "../operations/operations"
import { sendOptions } from "../doubler/doublerReads"

/** A game this account opened, with the hash of the batch that opened it. */
export type OpenedHotPotatoGame = CreatedHotPotatoGame & { txHash: string }

/** What a hot potato send uses of its operation. */
export type HotPotatoOperation = Pick<OperationHandle, "operationId" | "sent">

export interface SessionHotPotato {
  /** The game's state per full link fragment, read again while a screen shows it. */
  state: Query<[fragment: string], HotPotatoState>
  /** The game's grabs, newest first, per fragment and grab count: a new grab reads them again. */
  history: Query<[fragment: string, grabs: string], PastGrab[]>
  /** The client of a full link fragment, built once per session. */
  client(fragment: string): Promise<HotPotatoClient>
  /** Opens a new game from the account's balance under `op`, its record saved before the batch is sent. */
  open(params: HotPotatoParams, op: HotPotatoOperation): Promise<OpenedHotPotatoGame>
  /** The class this build opens games with, which a game this account opened before may predate. */
  classId: Query<[], string>
}

/** How often a shown game is read again: another player's grab moves the price and the clock. */
const HOT_POTATO_POLL_MS = 4_000

export interface SessionHotPotatoDeps {
  query: QueryFactory
  /** What reading a game takes; a visitor has it too. */
  read: () => Promise<HotPotatoReadDeps>
  /** The account's send deps; null for a visitor, who watches games and plays none. */
  signer: (() => Promise<HotPotatoDeps>) | null
  games: HotPotatoGames | null
  /** The page's wall time, ms. */
  now: () => number
  fakes?: Partial<Pick<PageLoaders, "hotPotatoClient" | "hotPotatoOpen">>
}

export function sessionHotPotato({
  query,
  read,
  signer,
  games,
  now,
  fakes,
}: SessionHotPotatoDeps): SessionHotPotato {
  const clients = new Map<string, Promise<HotPotatoClient>>()
  const client = (fragment: string) => {
    let held = clients.get(fragment)
    if (!held) {
      const link = decodeHotPotatoInline(fragment)
      held = fakes?.hotPotatoClient
        ? Promise.resolve(fakes.hotPotatoClient(link))
        : read().then((d) => createHotPotatoClient(d, link, signer ?? undefined))
      // A failed build is built again on the next read.
      held.catch(() => clients.delete(fragment))
      clients.set(fragment, held)
    }
    return held
  }
  return {
    client,
    open: async (params, op) => {
      const options = sendOptions(op)
      const keep = async (created: CreatedHotPotatoGame) => {
        if (!games) throw new WalletError("wallet.notReady", "a visitor keeps no games")
        await games.put(doublerGameRecord(created, now(), op.operationId))
      }
      if (fakes?.hotPotatoOpen) return fakes.hotPotatoOpen(params, keep, options)
      if (!signer) throw new WalletError("wallet.notReady", "opening a game needs an account")
      return createHotPotatoGame(await signer(), params, keep, options)
    },
    state: query<[fragment: string], HotPotatoState>("hotPotatoState", {
      load: async (fragment) => (await client(fragment)).state(),
      poll: HOT_POTATO_POLL_MS,
      stale: HOT_POTATO_POLL_MS,
    }),
    history: query<[fragment: string, grabs: string], PastGrab[]>("hotPotatoHistory", {
      load: async (fragment) => (await client(fragment)).history(),
      final: () => true,
    }),
    classId: query<[], string>("hotPotatoClassId", {
      load: async () => (await hotPotatoClassId()).toString(),
    }),
  }
}
