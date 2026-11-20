/**
 * Dev `/dev/mock/potato/<name>[?wait=<s>]`: the hot potato screen over a fake client, for screenshots only. Each mock
 * starts the game where its name says: nobody holding it, someone or this wallet holding it with time left, its last
 * seconds, run out, settled or cancelled. A grab, settle, collect or cancel lands `wait` seconds later.
 * `/dev/mock/potatoes/<name>` is the Games page: `new` and `new-failed` set up a game over a fake open, and `games`
 * lists the hot potatoes this wallet opened, one made with an older class. Nothing here reads or writes a chain.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { WalletError } from "@obsidion/core/errors"
import {
  bytesToBase64Url,
  encodeHotPotatoInline,
  encodeLinkFragment,
  holderPayout,
  hotPotatoClassId,
  LinkKind,
  nextPrice,
  potFee,
  type HotPotatoClient,
  type HotPotatoConfig,
  type HotPotatoGame,
  type PastGrab,
} from "@obsidion/sdk"
import type { WebWalletConfig } from "../config/env"
import type { PotatoGameMockName, PotatoMockName } from "../app/devRoutes"
import type { Session } from "../session/session"
import type { DemoMock } from "./demoMock"

const E = 10n ** 18n

interface PotatoDef {
  /** Grabs before the screen opens. */
  grabs: number
  /** Seconds the holder has left; negative once it ran out. Unset with grabs: the last grab is still landing. */
  left?: number
  /** This wallet holds it. */
  mine?: boolean
  /** This wallet opened it. */
  opener?: boolean
  over?: boolean
  /** Another grab lands the moment this wallet confirms its own. */
  beaten?: boolean
}

export const POTATO_MOCKS: Record<PotatoMockName, PotatoDef> = {
  "cold": { grabs: 0 },
  "cold-opener": { grabs: 0, opener: true },
  "ticking": { grabs: 3, left: 462 },
  "mine": { grabs: 4, left: 250, mine: true },
  "last-seconds": { grabs: 6, left: 41 },
  "landing": { grabs: 2 },
  "beaten": { grabs: 3, left: 380, beaten: true },
  "ran-out": { grabs: 5, left: -20 },
  "ran-out-mine": { grabs: 5, left: -20, mine: true },
  "won": { grabs: 5, left: -90, mine: true, over: true },
  "settled": { grabs: 5, left: -90, over: true },
  "cancelled": { grabs: 0, opener: true, over: true },
}

const CONFIG: HotPotatoConfig = {
  token: AztecAddress.ZERO,
  admin: AztecAddress.ZERO,
  seed: 10n * E,
  price: 1n * E,
  stepBps: 5_000n,
  feeBps: 500n,
  timer: 600n,
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const PROMPT_MS = 700
const nowS = () => BigInt(Math.floor(Date.now() / 1000))

/** The game after `grabs` grabs from the mock's terms, and the grabs that made it, newest first. */
function played(grabs: number, mine: (grab: number) => boolean) {
  let game: HotPotatoGame = {
    pot: CONFIG.seed,
    price: CONFIG.price,
    paid: 0n,
    holder: AztecAddress.ZERO,
    grabs: 0n,
    over: false,
  }
  const past: PastGrab[] = []
  for (let g = 0; g < grabs; g++) {
    past.unshift({ grab: BigInt(g), paid: game.price, mine: mine(g) })
    game = {
      pot: game.pot + game.price,
      price: nextPrice(CONFIG, game.price),
      paid: game.price,
      holder: AztecAddress.fromNumberUnsafe(100 + g),
      grabs: game.grabs + 1n,
      over: false,
    }
  }
  return { game, past }
}

/** A fake game: grabs, settles, collects and cancels land `wait` seconds after their confirm. */
function fakeHotPotato(def: PotatoDef, wait: number): HotPotatoClient {
  // This wallet's earlier grab, two before its current one, so the history shows it twice.
  const mineAt = (g: number) => def.mine === true && (g === def.grabs - 1 || g === def.grabs - 3)
  let { game, past } = played(def.grabs, mineAt)
  game = { ...game, over: def.over === true }
  let mine = def.mine === true
  let deadline = def.left === undefined ? undefined : nowS() + BigInt(def.left)
  /** When a grab still landing is found, ms: until then the deadline is unknown. */
  let landsAt = def.grabs > 0 && def.left === undefined ? Date.now() + wait * 1_000 : 0
  let winnings = def.over && mine ? holderPayout(game.pot, CONFIG) : 0n
  const txHash = `0x${"ab".repeat(32)}`
  const take = (byMe: boolean) => {
    past = [{ grab: game.grabs, paid: game.price, mine: byMe }, ...past]
    game = {
      pot: game.pot + game.price,
      price: nextPrice(CONFIG, game.price),
      paid: game.price,
      holder: AztecAddress.fromNumberUnsafe(200 + Number(game.grabs)),
      grabs: game.grabs + 1n,
      over: false,
    }
    mine = byMe
    deadline = nowS() + CONFIG.timer
  }
  return {
    async state() {
      if (landsAt && Date.now() >= landsAt) {
        deadline = nowS() + CONFIG.timer
        landsAt = 0
      }
      return {
        game,
        config: CONFIG,
        mine,
        opener: def.opener === true,
        winnings,
        ...(deadline !== undefined &&
          !landsAt && {
            lastGrab: { block: 1, timestamp: deadline - CONFIG.timer },
            deadline,
          }),
      }
    },
    history: async () => past,
    prepare: async () => undefined,
    async grab(expectedPrice, options) {
      await sleep(PROMPT_MS)
      if (def.beaten && !mine) {
        take(false)
        throw new WalletError("hotPotato.priceMoved", "price moved")
      }
      if (game.over) throw new WalletError("hotPotato.over")
      if (expectedPrice !== game.price) throw new WalletError("hotPotato.priceMoved", "price moved")
      if (deadline !== undefined && nowS() >= deadline)
        throw new WalletError("hotPotato.timerRanOut")
      options?.onAuthorized?.()
      await sleep(wait * 1_000)
      await options?.onTxHash?.(txHash, { expiresAtMs: Date.now() + 60_000 })
      const grab = game.grabs
      take(true)
      return { txHash, grab }
    },
    async settle() {
      if (game.over) throw new WalletError("hotPotato.over")
      if (deadline === undefined || nowS() < deadline)
        throw new WalletError("hotPotato.timerRunning")
      await sleep(wait * 1_000)
      game = { ...game, over: true }
      const fee = potFee(game.pot, CONFIG)
      if (mine) winnings = game.pot - fee
      return { payout: game.pot - fee, fee, mine }
    },
    async sweep() {
      if (winnings === 0n) return 0n
      await sleep(wait * 1_000)
      const moved = winnings
      winnings = 0n
      return moved
    },
    async cancel() {
      if (game.grabs > 0n) throw new WalletError("hotPotato.grabbed")
      await sleep(wait * 1_000)
      game = { ...game, over: true }
      return txHash
    },
  }
}

/** The mock's link, which the dev route opens. */
function mockFragment(config: Pick<WebWalletConfig, "l1ChainId">): string {
  return encodeHotPotatoInline({
    secret: new Fr(1n),
    classId: new Fr(2n),
    chainId: config.l1ChainId,
    rollupVersion: 1,
    seed: Uint8Array.from({ length: 16 }, (_, i) => i * 5),
  })
}

export function hotPotatoMock(name: string, query: URLSearchParams): DemoMock | undefined {
  const def = POTATO_MOCKS[name as PotatoMockName] as PotatoDef | undefined
  if (!def) return undefined
  const client = fakeHotPotato(def, Math.max(1, Number(query.get("wait") ?? 4)))
  return {
    connected: false,
    loaders: { hotPotatoClient: () => client },
    seed: async (session) => ({ hotPotato: mockFragment(session.page.config) }),
  }
}

/** The games list's records: two this build opens, an hour and three days old, and one of an older class. */
async function seedGames(session: Session, config: Pick<WebWalletConfig, "l1ChainId">) {
  const classId = (await hotPotatoClassId()).toString()
  const now = Date.now()
  const games = [
    { game: 11, classId, createdAt: now - 3_600_000 },
    { game: 12, classId, createdAt: now - 3 * 86_400_000 },
    { game: 13, classId: new Fr(2n).toString(), createdAt: now - 20 * 86_400_000 },
  ]
  for (const { game, classId: gameClass, createdAt } of games)
    await session.hotPotatoGames?.put({
      game: AztecAddress.fromNumberUnsafe(game).toString(),
      seed: bytesToBase64Url(Uint8Array.from({ length: 16 }, (_, i) => i * game)),
      classId: gameClass,
      chainId: config.l1ChainId,
      rollupVersion: 1,
      createdAt,
    })
}

const GAME_DEFS: Record<PotatoGameMockName, { opens: boolean; games: boolean }> = {
  "new": { opens: true, games: false },
  "new-failed": { opens: false, games: false },
  "games": { opens: true, games: true },
}

export function hotPotatoGamesMock(name: string, query: URLSearchParams): DemoMock | undefined {
  const def = GAME_DEFS[name as PotatoGameMockName] as
    | { opens: boolean; games: boolean }
    | undefined
  if (!def) return undefined
  const wait = Math.max(1, Number(query.get("wait") ?? 4))
  const client = fakeHotPotato(POTATO_MOCKS["cold-opener"], wait)
  return {
    connected: false,
    balance: 2_500n * E,
    loaders: {
      hotPotatoClient: () => client,
      async hotPotatoOpen(_params, save, options) {
        const seed = Uint8Array.from({ length: 16 }, (_, i) => i * 13)
        const created = {
          link: { secret: new Fr(3n), classId: new Fr(2n), chainId: 1, rollupVersion: 1, seed },
          game: AztecAddress.fromNumberUnsafe(14),
          shortFragment: encodeLinkFragment(LinkKind.HotPotato, seed),
        }
        await save(created)
        await sleep(wait * 1_000)
        if (!def.opens) throw new WalletError("unknown", "open reverted")
        const txHash = `0x${"cd".repeat(32)}`
        await options.onTxHash?.(txHash, { expiresAtMs: Date.now() + 60_000 })
        return { ...created, txHash }
      },
    },
    async seed(session) {
      if (def.games) await seedGames(session, session.page.config)
      return {}
    },
  }
}
