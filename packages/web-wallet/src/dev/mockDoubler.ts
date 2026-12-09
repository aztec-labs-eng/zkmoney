/**
 * Dev `/dev/mock/doubler/<name>[?wait=<s>]`: the doubler screen over a fake client, for screenshots
 * only. Each mock starts the game where its name says; a play lands `wait` seconds later, won or
 * lost as the mock says. An `admin` mock's game is this wallet's, so its treasury shows and a
 * withdrawal lands `wait` seconds later. `read=<s>` holds the game's first read that long, to show the
 * frame it loads in. `/dev/mock/game/<name>[?wait=<s>]` is the Games page:
 * `games` lists the games this wallet opened, one of them made with an older class, `empty` lists
 * none, and `open` and `failed` set up a new game over a fake open. Nothing here reads or writes a
 * chain.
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
  type DoublerPastFlip,
  type PendingFlip,
} from "@obsidion/sdk"
import type { WebWalletConfig } from "../config/env"
import type { DoublerMockName, GameMockName } from "../app/devRoutes"
import { roundAt, roundAtOrAfter } from "../ui/doubler/doubler"
import type { Page, Session } from "@obsidion/front-core"
import type { DemoMock } from "./demoMock"
import { delay } from "./delay"
import { DEMO_L2_ADDRESS, DEMO_L2_TOKEN, DEMO_NETWORK_ID } from "./demoFixtures"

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
  /** The game's six flips before the pot shows past flips. */
  history?: true
  /** A "pot" game, whose winner holds the pot until they withdraw it; classic otherwise. */
  pot?: true
  /** Who holds a "pot" game's pot at first: this wallet, or another player; the house otherwise. */
  holder?: "mine" | "other"
  /** This wallet's withdrawal of the pot it holds reverts. */
  withdrawFails?: true
  /** A win emptied the treasury, so no pot reopened. */
  empty?: true
  /** The token moves at most $60 at once, so a win on the $40 pot could not be paid. */
  capped?: true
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
  "doubler-won": { wins: true, hoursLeft: 31, pot: true },
  "doubler-lost": { wins: false, hoursLeft: 31, pot: true },
  "doubler-held": { wins: true, pot: true, holder: "mine" },
  "doubler-held-fails": { wins: true, pot: true, holder: "mine", withdrawFails: true },
  "doubler-other": { wins: true, pot: true, holder: "other" },
  "history": { wins: true, hoursLeft: 30, history: true },
  "empty": { wins: true, hoursLeft: 30, empty: true, history: true },
  "empty-admin": { wins: true, hoursLeft: 30, empty: true, admin: true },
  "over-cap": { wins: true, hoursLeft: 30, capped: true },
  "over-cap-lost": { wins: false, pending: "other", capped: true },
}

/** What a mock win pays: the pot and its stake, less a 2.5% cut. */
const payoutOf = (stake: bigint) => stake * 2n - (stake * 250n) / 10_000n

/** Flips 0 to 5, newest first, that leave the $40 pot: losses double it, wins reseed it at $10. */
const PAST: DoublerPastFlip[] = [
  { flip: 5n, heads: true, stake: 20n * E, won: false, payout: 0n, potAfter: 40n * E, mine: false },
  { flip: 4n, heads: false, stake: 10n * E, won: false, payout: 0n, potAfter: 20n * E, mine: true },
  {
    flip: 3n,
    heads: true,
    stake: 20n * E,
    won: true,
    payout: payoutOf(20n * E),
    potAfter: 10n * E,
    mine: false,
  },
  { flip: 2n, heads: true, stake: 10n * E, won: false, payout: 0n, potAfter: 20n * E, mine: false },
  {
    flip: 1n,
    heads: false,
    stake: 20n * E,
    won: true,
    payout: payoutOf(20n * E),
    potAfter: 10n * E,
    mine: true,
  },
  {
    flip: 0n,
    heads: false,
    stake: 10n * E,
    won: false,
    payout: 0n,
    potAfter: 20n * E,
    mine: false,
  },
]

/** This wallet's bet address that holds a mock pot, and another player's. */
const MINE = AztecAddress.fromBigIntUnsafe(0xb1n)
const OTHER = AztecAddress.fromBigIntUnsafe(0xb2n)

/** The mock's link, which the dev route opens: its class is the game's, as a real link's. */
async function mockDoublerFragment(
  config: Pick<WebWalletConfig, "l1ChainId">,
  variant: DoublerConfig["variant"],
): Promise<string> {
  return encodeDoublerInline({
    secret: new Fr(1n),
    classId: await doublerClassId(variant),
    chainId: config.l1ChainId,
    rollupVersion: 1,
    seed: Uint8Array.from({ length: 16 }, (_, i) => i * 7),
  })
}

type PageClock = Pick<Page, "now" | "seconds">

/** How long the mock's passkey prompt, the bet's proof, and its block's discovery each take, ms. */
const PROMPT_MS = 700
const PROVE_MS = 4_000
const LAND_MS = 3_000
/** A winner's claim proves the settle's drand check: tens of seconds on a phone, as on staging. */
const CLAIM_MS = 25_000
/** The mock rollup's slot, s: a bet's block carries its slot's start. */
const SLOT_S = 12

/** A fake game, and the drand rounds it reveals: a placed flip lands as the mock says, the round its bet gives. */
function fakeDoubler(def: MockDef, wait: number, clock: () => PageClock) {
  const now = () => BigInt(Math.floor(clock().now() / 1000))
  const config: DoublerConfig = {
    token: AztecAddress.ZERO,
    admin: def.admin ? AztecAddress.fromStringUnsafe(DEMO_L2_ADDRESS) : AztecAddress.ZERO,
    seed: 10n * E,
    feeBps: def.pot ? 0n : 250n,
    variant: def.pot ? "pot" : "classic",
    drandGenesis: EVMNET_GENESIS,
    settleDelay: BigInt(wait),
  }
  const opened = now() - 172_800n + BigInt(Math.round((def.hoursLeft ?? 40) * 3600))
  let game: DoublerGame = {
    pot: def.empty ? 0n : POT,
    treasury: def.empty ? 0n : 1_000n * E,
    openedAt: opened,
    stake: 0n,
    heads: true,
    player: AztecAddress.ZERO,
    flips: 6n,
    holder: def.holder === "mine" ? MINE : def.holder === "other" ? OTHER : AztecAddress.ZERO,
  }
  let past = def.history ? PAST : []
  /** Settles the pending flip as the mock says it lands, and keeps it in the history. */
  const settleFlip = () => {
    if (!flip) return undefined
    const { wins, heads, stake, mine } = flip
    // A "pot" game pays no one: the stake joins the pot, and its winner holds it.
    const payout = wins && !def.pot ? payoutOf(stake) : 0n
    game = {
      ...game,
      pot: wins && !def.pot ? config.seed : game.pot + stake,
      stake: 0n,
      flips: game.flips + 1n,
      openedAt: now(),
      holder: def.pot && wins ? (mine ? MINE : OTHER) : game.holder,
    }
    past = [{ flip: flip.flip, heads, stake, won: wins, payout, potAfter: game.pot, mine }, ...past]
    const result = { flip: flip.flip, heads: wins === heads, won: wins, payout, pot: game.pot }
    flip = undefined
    return result
  }
  /** The pending flip, its bet's block found from `foundAt`, ms. */
  let flip: (PendingFlip & { wins: boolean; foundAt: number }) | undefined
  const place = (
    heads: boolean,
    mine: boolean,
    wins: boolean,
    betTimestamp: number,
    foundAt: number,
  ) => {
    game = { ...game, stake: game.pot, heads }
    flip = {
      flip: game.flips,
      stake: game.pot,
      heads,
      mine,
      wins,
      foundAt,
      betBlock: 1,
      betTimestamp,
      targetRound: roundAtOrAfter(config, BigInt(betTimestamp) + config.settleDelay),
    }
  }
  if (def.pending) place(true, def.pending === "mine", def.wins, Number(now()) - 5, 0)
  const client: DoublerClient = {
    game: async () => game,
    config: async () => config,
    maxTransfer: async () => (def.capped ? 60n * E : undefined),
    pending: async () => {
      if (!flip) return undefined
      const { wins: _wins, foundAt, ...pending } = flip
      if (clock().now() >= foundAt) return pending
      const { betBlock: _block, betTimestamp: _time, targetRound: _round, ...landing } = pending
      return landing
    },
    async play(heads, expectedPot, options) {
      await delay(clock(), PROMPT_MS)
      if (def.beaten) {
        game = { ...game, pot: game.pot * 2n, flips: game.flips + 1n }
        throw new WalletError("doubler.potMoved", "stake must match the pot")
      }
      // The bet's batch settles a pending flip whose round is out first, as the real one does.
      if (flip) {
        if (!flip.targetRound || clock().now() < roundAt(config, flip.targetRound))
          throw new WalletError("doubler.roundNotOut", "the pending flip's round is not out")
        settleFlip()
      }
      if (expectedPot !== game.pot)
        throw new WalletError("doubler.potMoved", "stake must match the pot")
      options?.onAuthorized?.()
      await delay(clock(), PROVE_MS)
      const txHash = `0x${"ab".repeat(32)}`
      await options?.onTxHash?.(txHash, { expiresAtMs: clock().now() + 60_000 })
      // Every block in a slot carries the slot's start.
      const slotStart = Number(now()) - (Number(now()) % SLOT_S)
      place(heads, true, def.wins, slotStart, clock().now() + LAND_MS)
      return { txHash, flip: game.flips }
    },
    // The winner's claim: it settles the flip and pays the main account at once.
    async settle() {
      if (!flip?.targetRound || clock().now() < roundAt(config, flip.targetRound))
        throw new WalletError("doubler.roundNotOut", "the pending flip's round is not out")
      const settling = flip.flip
      // A "pot" game's settle moves no tokens: a plain batch, proved like a bet.
      await delay(clock(), def.pot ? PROVE_MS : CLAIM_MS)
      // A bet's batch that settled this flip first spent its nullifier: this settle reverts, as it would on chain.
      if (flip?.flip !== settling)
        throw new WalletError("tx.failed", "the flip was settled already")
      const result = settleFlip()
      if (!result) throw new WalletError("doubler.noFlipPending")
      return result
    },
    sweep: async () => 0n,
    holding: async () => game.holder.equals(MINE),
    async withdrawPot(options) {
      if (game.stake > 0n) throw new WalletError("doubler.flipPending")
      if (!game.holder.equals(MINE)) throw new WalletError("doubler.notHolder")
      await delay(clock(), PROVE_MS)
      if (def.withdrawFails) throw new WalletError("tx.failed", "withdrawal reverted")
      const txHash = `0x${"cf".repeat(32)}`
      await options?.onTxHash?.(txHash, { expiresAtMs: clock().now() + 60_000 })
      game = { ...game, pot: config.seed, holder: AztecAddress.ZERO, openedAt: now() }
      return txHash
    },
    async withdrawTreasury(amount, options) {
      await delay(clock(), wait * 1_000)
      if (def.admin === "fails") throw new WalletError("unknown", "withdrawal reverted")
      if (amount <= 0n || amount > game.treasury) throw new WalletError("doubler.overTreasury")
      game = { ...game, treasury: game.treasury - amount }
      const txHash = `0x${"ef".repeat(32)}`
      await options?.onTxHash?.(txHash, { expiresAtMs: clock().now() + 60_000 })
      return txHash
    },
    chainTime: async () => now(),
    async expire(options) {
      if (game.stake > 0n) throw new WalletError("doubler.flipPending")
      await delay(clock(), PROVE_MS)
      const txHash = `0x${"ab".repeat(32)}`
      await options?.onTxHash?.(txHash, { expiresAtMs: clock().now() + 60_000 })
      const treasury = game.treasury + game.pot
      game = { ...game, treasury: treasury - config.seed, pot: config.seed, openedAt: now() }
      return txHash
    },
    prepare: async () => undefined,
    history: async () => past,
  }
  const reveal = async (round: bigint): Promise<boolean> => {
    if (clock().now() < roundAt(config, round))
      throw new WalletError("unknown", "round not published")
    if (flip?.targetRound !== round) throw new WalletError("unknown", "no flip on this round")
    return flip.wins === flip.heads
  }
  return { client, reveal }
}

/** The games list's records: one of each game this build opens, a day and a week old, and one of an older class. */
async function seedGames(
  session: Session,
  config: Pick<WebWalletConfig, "l1ChainId">,
  now: number,
) {
  const classId = (await doublerClassId("classic")).toString()
  const potClassId = (await doublerClassId("pot")).toString()
  const games = [
    { game: 1, classId, createdAt: now - 26 * 3_600_000 },
    { game: 2, classId: potClassId, createdAt: now - 7 * 86_400_000 },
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

export function doublerMock(
  name: string,
  query: URLSearchParams,
  clock: () => PageClock,
): DemoMock | undefined {
  const def = DOUBLER_MOCKS[name as DoublerMockName]
  if (!def) return undefined
  const wait = Math.max(8, Number(query.get("wait") ?? 20))
  const { client, reveal } = fakeDoubler(def, wait, clock)
  const read = Number(query.get("read") ?? 0) * 1_000
  const game = client.game
  let held = read > 0
  client.game = async () => {
    if (held) await delay(clock(), read)
    held = false
    return game()
  }
  return {
    connected: false,
    loaders: {
      doublerClient: () => client,
      doublerReveal: reveal,
      slotGrid: async () => ({ l1GenesisTime: 0, slotDuration: SLOT_S }),
      doublerRowBase,
    },
    seed: async (session) => ({
      doubler: await mockDoublerFragment(session.page.config, def.pot ? "pot" : "classic"),
    }),
  }
}

/** The demo network's token, with no chain to read it from. */
const doublerRowBase = async () => ({
  networkId: DEMO_NETWORK_ID,
  token: {
    address: DEMO_L2_TOKEN,
    name: "DAI",
    symbol: "DAI",
    decimals: 18,
    logo: "",
    price: 1,
    amount: 0,
  },
})

interface GameDef {
  /** Whether a new game opens or fails. */
  opens: boolean
  /** The page lists games this wallet opened, each one's link its own game. */
  games: boolean
}

const GAME_DEFS: Record<GameMockName, GameDef> = {
  open: { opens: true, games: false },
  failed: { opens: false, games: false },
  games: { opens: true, games: true },
  empty: { opens: true, games: false },
}

export function gameMock(
  name: string,
  query: URLSearchParams,
  clock: () => PageClock,
): DemoMock | undefined {
  const def = GAME_DEFS[name as GameMockName] as GameDef | undefined
  if (!def) return undefined
  const { opens } = def
  const wait = Math.max(1, Number(query.get("wait") ?? 4))
  const { client, reveal } = fakeDoubler(DOUBLER_MOCKS.admin, Math.max(8, wait), clock)
  return {
    connected: false,
    balance: 2_500n * E,
    loaders: {
      doublerRowBase,
      doublerClient: () => client,
      doublerReveal: reveal,
      async doublerOpen(_game, save, options) {
        const seed = Uint8Array.from({ length: 16 }, (_, i) => i * 11)
        const created = {
          link: { secret: new Fr(3n), classId: new Fr(2n), chainId: 1, rollupVersion: 1, seed },
          game: AztecAddress.fromNumberUnsafe(3),
          shortFragment: encodeLinkFragment(LinkKind.Doubler, seed),
        }
        await save(created)
        await delay(clock(), wait * 1_000)
        if (!opens) throw new WalletError("unknown", "open reverted")
        const txHash = `0x${"cd".repeat(32)}`
        await options.onTxHash?.(txHash, { expiresAtMs: clock().now() + 60_000 })
        return { ...created, txHash }
      },
    },
    async seed(session) {
      if (def.games) await seedGames(session, session.page.config, session.page.now())
      return {}
    },
  }
}
