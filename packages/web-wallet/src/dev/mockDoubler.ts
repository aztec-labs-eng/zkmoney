/**
 * Dev `/dev/mock/doubler/<name>[?wait=<s>]`: the doubler screen over a fake client, for screenshots
 * only. Each mock starts the game where its name says; a play lands `wait` seconds later, won or
 * lost as the mock says. An `admin` mock's game is this wallet's, so its treasury shows and a
 * withdrawal lands `wait` seconds later; `games` lists the games this wallet opened, one of them
 * made with an older class. `/dev/mock/game/<name>[?wait=<s>]` sets up a new game over a fake
 * open. Nothing here reads or writes a chain.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { WalletError } from "@obsidion/core/errors"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  encodeDoublerInline,
  bytesToBase64Url,
  doublerClassId,
  encodeLinkFragment,
  LinkKind,
  type DoublerClient,
  type DoublerConfig,
  type DoublerGame,
  type FlipResult,
  type PendingFlip,
} from "@obsidion/sdk"
import type { WebWalletConfig } from "../config/env"
import type { DoublerMockName, GameMockName } from "../app/devRoutes"
import { roundAt, roundAtOrAfter } from "../features/doubler/doubler"
import type { Session } from "../session/session"
import type { DemoMock } from "./demoMock"
import { DEMO_L2_ADDRESS } from "./demoFixtures"

const E = 10n ** 18n
const EVMNET_GENESIS = 1_727_521_075n
const POT = 40n * E

interface MockDef {
  /** How a flip this wallet places lands. */
  wins: boolean
  /** Hours the open pot has left. */
  hoursLeft?: number
  /** A flip placed already: this wallet's, or another's. */
  pending?: "mine" | "other"
  /** Another player flips the moment this wallet confirms. */
  beaten?: boolean
  /** This wallet opened the game, so it withdraws the treasury; `"fails"` reverts the withdrawal. */
  admin?: true | "fails"
  /** The screen lists this wallet's games instead of opening one. */
  games?: boolean
}

export const DOUBLER_MOCKS: Record<DoublerMockName, MockDef> = {
  "pot": { wins: true, hoursLeft: 47.5 },
  "won": { wins: true, hoursLeft: 31 },
  "lost": { wins: false, hoursLeft: 31 },
  "beaten": { wins: true, hoursLeft: 12, beaten: true },
  "pending-mine": { wins: true, pending: "mine" },
  "pending-other": { wins: false, pending: "other" },
  "expired": { wins: true, hoursLeft: -1 },
  "admin": { wins: true, hoursLeft: 30, admin: true },
  "admin-failed": { wins: true, hoursLeft: 30, admin: "fails" },
  "games": { wins: true, hoursLeft: 30, admin: true, games: true },
}

/** The mock's link, which the dev route opens. */
function mockDoublerFragment(config: Pick<WebWalletConfig, "l1ChainId">): string {
  return encodeDoublerInline({
    secret: new Fr(1n),
    classId: new Fr(2n),
    chainId: config.l1ChainId,
    rollupVersion: 1,
    seed: Uint8Array.from({ length: 16 }, (_, i) => i * 7),
  })
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function fakeDoubler(def: MockDef, wait: number): DoublerClient {
  const now = () => BigInt(Math.floor(Date.now() / 1000))
  const config: DoublerConfig = {
    token: AztecAddress.ZERO,
    admin: def.admin ? AztecAddress.fromStringUnsafe(DEMO_L2_ADDRESS) : AztecAddress.ZERO,
    seed: 10n * E,
    feeBps: 250n,
    drandGenesis: EVMNET_GENESIS,
    settleDelay: BigInt(wait),
  }
  const opened = now() - 172_800n + BigInt(Math.round((def.hoursLeft ?? 40) * 3600))
  let game: DoublerGame = {
    pot: POT,
    treasury: 1_000n * E,
    openedAt: opened,
    stake: 0n,
    heads: true,
    player: AztecAddress.ZERO,
    flips: 6n,
  }
  let flip: (PendingFlip & { wins: boolean }) | undefined
  const place = (heads: boolean, mine: boolean, wins: boolean, betTimestamp: number) => {
    game = { ...game, stake: game.pot, heads }
    flip = {
      flip: game.flips,
      stake: game.pot,
      heads,
      mine,
      wins,
      betBlock: 1,
      betTimestamp,
      targetRound: roundAtOrAfter(config, BigInt(betTimestamp) + config.settleDelay),
    }
  }
  if (def.pending) place(true, def.pending === "mine", def.wins, Number(now()) - 5)
  return {
    game: async () => game,
    config: async () => config,
    pending: async () => flip && { ...flip },
    prepare: async () => undefined,
    async play(heads, expectedPot) {
      await sleep(1_200)
      if (def.beaten) {
        game = { ...game, pot: game.pot * 2n, flips: game.flips + 1n }
        throw new WalletError("unknown", "stake must match the pot")
      }
      if (expectedPot !== game.pot) throw new WalletError("unknown", "stake must match the pot")
      place(heads, true, def.wins, Number(now()))
      return { txHash: `0x${"ab".repeat(32)}`, flip: game.flips }
    },
    async settle(): Promise<FlipResult> {
      if (!flip?.targetRound || Date.now() < roundAt(config, flip.targetRound))
        throw new WalletError("unknown", "round not out")
      await sleep(800)
      const { wins, stake, heads } = flip
      const landed = wins === heads
      const payout = wins ? game.pot * 2n - (game.pot * config.feeBps) / 10_000n : 0n
      game = wins
        ? { ...game, pot: config.seed, stake: 0n, flips: game.flips + 1n, openedAt: now() }
        : { ...game, pot: game.pot + stake, stake: 0n, flips: game.flips + 1n, openedAt: now() }
      const result = { flip: flip.flip, heads: landed, won: wins, payout }
      flip = undefined
      return result
    },
    sweep: async () => 0n,
    async withdrawTreasury(amount, options) {
      await sleep(wait * 1_000)
      if (def.admin === "fails") throw new WalletError("unknown", "withdrawal reverted")
      if (amount <= 0n || amount > game.treasury) throw new WalletError("doubler.overTreasury")
      game = { ...game, treasury: game.treasury - amount }
      const txHash = `0x${"ef".repeat(32)}`
      await options?.onTxHash?.(txHash, { expiresAtMs: Date.now() + 60_000 })
      return txHash
    },
  }
}

/** The games list's records: two this build opens, a day and a week old, and one of an older class. */
async function seedGames(session: Session, config: Pick<WebWalletConfig, "l1ChainId">) {
  const classId = (await doublerClassId()).toString()
  const now = Date.now()
  const games = [
    { game: 1, classId, createdAt: now - 26 * 3_600_000 },
    { game: 2, classId, createdAt: now - 7 * 86_400_000 },
    { game: 3, classId: new Fr(2n).toString(), createdAt: now - 30 * 86_400_000 },
  ]
  for (const { game, classId: gameClass, createdAt } of games)
    await session.doublerGames?.put({
      game: AztecAddress.fromNumberUnsafe(game).toString(),
      seed: bytesToBase64Url(Uint8Array.from({ length: 16 }, (_, i) => i * game)),
      classId: gameClass,
      chainId: config.l1ChainId,
      rollupVersion: 1,
      createdAt,
    })
}

export function doublerMock(name: string, query: URLSearchParams): DemoMock | undefined {
  const def = DOUBLER_MOCKS[name as DoublerMockName]
  if (!def) return undefined
  const wait = Math.max(8, Number(query.get("wait") ?? 20))
  const client = fakeDoubler(def, wait)
  return {
    connected: false,
    loaders: { doublerClient: () => client },
    async seed(session) {
      if (def.games) await seedGames(session, session.page.config)
      return { doubler: mockDoublerFragment(session.page.config) }
    },
  }
}

/** Whether a new game opens or fails. */
const GAME_OPENS: Record<GameMockName, boolean> = { open: true, failed: false }

export function gameMock(name: string, query: URLSearchParams): DemoMock | undefined {
  const opens = GAME_OPENS[name as GameMockName] as boolean | undefined
  if (opens === undefined) return undefined
  const wait = Math.max(1, Number(query.get("wait") ?? 4))
  return {
    connected: false,
    balance: 2_500n * E,
    loaders: {
      async doublerOpen(_game, save, options) {
        const seed = Uint8Array.from({ length: 16 }, (_, i) => i * 11)
        const created = {
          link: { secret: new Fr(3n), classId: new Fr(2n), chainId: 1, rollupVersion: 1, seed },
          game: AztecAddress.fromNumberUnsafe(3),
          shortFragment: encodeLinkFragment(LinkKind.Doubler, seed),
        }
        await save(created)
        await sleep(wait * 1_000)
        if (!opens) throw new WalletError("unknown", "open reverted")
        const txHash = `0x${"cd".repeat(32)}`
        await options.onTxHash?.(txHash, { expiresAtMs: Date.now() + 60_000 })
        return { ...created, txHash }
      },
    },
    seed: async () => ({}),
  }
}
