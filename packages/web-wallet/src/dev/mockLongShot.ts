/**
 * Dev `/dev/mock/long-shot/<name>[?wait=<s>]`: the Long shot screen over a fake client, for screenshots only. Each mock
 * starts the game where its name says; a play lands `wait` seconds later, won or lost as the mock says. `?wait=0` puts
 * every round out already, as a capture's frozen clock never reaches a later one. An `admin`
 * mock's game is this wallet's, so its reserve shows and a withdrawal lands `wait` seconds later.
 * `/dev/mock/long-shot-game/<name>[?wait=<s>]` is the Games page: `games` lists the Long shot games this wallet opened
 * beside a doubler, one of them made with an older class, and `open` and `failed` set up a new game over a fake open.
 * Nothing here reads or writes a chain.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { WalletError } from "@obsidion/core/errors"
import {
  bytesToBase64Url,
  doublerClassId,
  encodeLinkFragment,
  encodeLongShotInline,
  LinkKind,
  longShotClassId,
  longShotPayout,
  longShotPotAfterSettle,
  prizeForMultiple,
  stakeForMultiple,
  type LongShotClient,
  type LongShotConfig,
  type LongShotGame,
  type LongShotPastBet,
  type PendingLongShot,
} from "@obsidion/sdk"
import type { WebWalletConfig } from "../config/env"
import type { LongShotGameMockName, LongShotMockName } from "../app/devRoutes"
import { roundAt, roundAtOrAfter } from "../features/doubler/doubler"
import type { Session } from "../session/session"
import type { DemoMock } from "./demoMock"
import { DEMO_L2_ADDRESS, DEMO_L2_TOKEN, DEMO_NETWORK_ID } from "./demoFixtures"

const E = 10n ** 18n
const EVMNET_GENESIS = 1_727_521_075n
const SEED = 500n * E
const MIN_STAKE = E / 100n
const FEE_BPS = 500n

interface MockDef {
  /** How a bet this wallet places lands. */
  wins: boolean
  /** The open pot. */
  pot?: bigint
  /** Hours the open pot has left. */
  hoursLeft?: number
  /** A bet placed already: this wallet's 100x, or another's 1,000x. */
  pending?: "mine" | "other"
  /** Another player bets the moment this wallet confirms. */
  beaten?: boolean
  /** This wallet opened the game, so it withdraws the reserve. */
  admin?: true
  /** The game's six shots before the pot shows past shots. */
  history?: true
}

export const LONG_SHOT_MOCKS: Record<LongShotMockName, MockDef> = {
  "pot": { wins: true, hoursLeft: 47.5 },
  "won": { wins: true, hoursLeft: 31 },
  "lost": { wins: false, hoursLeft: 31 },
  "beaten": { wins: true, hoursLeft: 12, beaten: true },
  "pending-mine": { wins: true, pending: "mine" },
  "pending-other": { wins: false, pending: "other" },
  "expired": { wins: true, hoursLeft: -1 },
  "too-small": { wins: true, pot: 2n * E, hoursLeft: 40 },
  "admin": { wins: true, hoursLeft: 30, admin: true },
  "history": { wins: true, hoursLeft: 30, history: true },
}

/** The past shots, oldest first: the stake, multiplier, outcome, and owner of each. */
const SHOTS: Array<{ stake: bigint; multiple: number; won: boolean; mine: boolean }> = [
  { stake: 5n * E, multiple: 100, won: false, mine: false },
  { stake: 10n * E, multiple: 10, won: false, mine: true },
  { stake: 1n * E, multiple: 50, won: true, mine: false },
  { stake: 25n * E, multiple: 2, won: false, mine: false },
  { stake: 5n * E, multiple: 20, won: false, mine: true },
  { stake: 2n * E, multiple: 100, won: false, mine: false },
]

/** Bets 0 to 5, newest first, from the seed: a loss grows the pot, a partial win trims it. */
function pastShots(): { past: LongShotPastBet[]; pot: bigint } {
  let pot = SEED
  const past = SHOTS.map(({ stake, multiple, won, mine }, i) => {
    const prize = prizeForMultiple(stake, multiple, pot)
    const payout = won ? longShotPayout(prize, stake, FEE_BPS) : 0n
    const potAfter = won ? (pot - prize >= MIN_STAKE ? pot - prize : SEED) : pot + stake
    const bet: LongShotPastBet = { bet: BigInt(i), pot, stake, prize, won, payout, potAfter, mine }
    pot = potAfter
    return bet
  })
  return { past: past.reverse(), pot }
}

/** A draw that lands `(stake, prize)` as `wins` says: mid-arc on a win, agonizing near-miss on a loss. */
function drawFor(prize: bigint, stake: bigint, wins: boolean): bigint {
  const span = prize + stake
  return wins ? stake / 2n : stake + ((span - stake) * 3n) / 100n
}

/** The mock's link, which the dev route opens. */
function mockLongShotFragment(config: Pick<WebWalletConfig, "l1ChainId">): string {
  return encodeLongShotInline({
    secret: new Fr(5n),
    classId: new Fr(6n),
    chainId: config.l1ChainId,
    rollupVersion: 1,
    seed: Uint8Array.from({ length: 16 }, (_, i) => i * 5),
  })
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** How long the mock's passkey prompt, the bet's proof, and its block's discovery each take, ms. */
const PROMPT_MS = 700
const PROVE_MS = 4_000
const LAND_MS = 3_000
/** A winner's claim proves the settle's drand check: tens of seconds on a phone, as on staging. */
const CLAIM_MS = 25_000
/** The mock rollup's slot, s: a bet's block carries its slot's start. */
const SLOT_S = 12

/** A fake game, and the drand rounds it reveals: a placed bet lands as the mock says, the round its bet gives. */
function fakeLongShot(def: MockDef, wait: number) {
  const now = () => BigInt(Math.floor(Date.now() / 1000))
  const config: LongShotConfig = {
    token: AztecAddress.ZERO,
    admin: def.admin ? AztecAddress.fromStringUnsafe(DEMO_L2_ADDRESS) : AztecAddress.ZERO,
    seed: SEED,
    feeBps: FEE_BPS,
    minStake: MIN_STAKE,
    drandGenesis: EVMNET_GENESIS,
    settleDelay: BigInt(wait),
  }
  const history = def.history ? pastShots() : undefined
  let past = history?.past ?? []
  let game: LongShotGame = {
    pot: history?.pot ?? def.pot ?? SEED,
    treasury: 1_000n * E,
    openedAt: now() - 172_800n + BigInt(Math.round((def.hoursLeft ?? 40) * 3600)),
    stake: 0n,
    prize: 0n,
    player: AztecAddress.ZERO,
    bets: BigInt(past.length),
  }
  /** The pending bet, its block found from `foundAt`, ms. */
  let pending: (PendingLongShot & { wins: boolean; foundAt: number }) | undefined
  /** Settles the pending bet as the mock says it lands, and keeps it in the history. */
  const settleBet = () => {
    if (!pending) return undefined
    const { wins, pot, stake, prize, mine, bet } = pending
    const payout = wins ? longShotPayout(prize, stake, FEE_BPS) : 0n
    const nextPot = longShotPotAfterSettle(game, config, wins)
    game = {
      ...game,
      pot: nextPot,
      stake: 0n,
      prize: 0n,
      bets: game.bets + 1n,
      openedAt: now(),
    }
    past = [{ bet, pot, stake, prize, won: wins, payout, potAfter: game.pot, mine }, ...past]
    pending = undefined
    return { bet, pot, stake, prize, won: wins, payout }
  }
  const place = (
    stake: bigint,
    prize: bigint,
    mine: boolean,
    wins: boolean,
    betTimestamp: number,
    foundAt: number,
  ) => {
    game = { ...game, stake, prize }
    pending = {
      bet: game.bets,
      pot: game.pot,
      stake,
      prize,
      mine,
      wins,
      foundAt,
      betBlock: 1,
      betTimestamp,
      targetRound: roundAtOrAfter(config, BigInt(betTimestamp) + config.settleDelay),
    }
  }
  if (def.pending) {
    const multiple = def.pending === "mine" ? 100 : 1000
    const stake = stakeForMultiple(game.pot, multiple, MIN_STAKE)
    place(stake, game.pot, def.pending === "mine", def.wins, Number(now()) - 5, 0)
  }
  const client: LongShotClient = {
    game: async () => game,
    config: async () => config,
    pending: async () => {
      if (!pending) return undefined
      const { wins: _wins, foundAt, ...shown } = pending
      if (Date.now() >= foundAt) return shown
      const { betBlock: _block, betTimestamp: _time, targetRound: _round, ...landing } = shown
      return landing
    },
    async play(expectedPot, stake, prize, options) {
      await sleep(PROMPT_MS)
      if (def.beaten) {
        const theirs = stakeForMultiple(game.pot, 20, MIN_STAKE)
        game = { ...game, pot: game.pot + theirs, bets: game.bets + 1n }
        throw new WalletError("longShot.potMoved", "the pot moved")
      }
      // The bet's batch settles a pending bet whose round is out first, as the real one does.
      if (pending) {
        if (!pending.targetRound || Date.now() < roundAt(config, pending.targetRound))
          throw new WalletError("longShot.roundNotOut", "the pending bet's round is not out")
        settleBet()
      }
      if (expectedPot !== game.pot) throw new WalletError("longShot.potMoved", "the pot moved")
      options?.onAuthorized?.()
      await sleep(PROVE_MS)
      const txHash = `0x${"ab".repeat(32)}`
      await options?.onTxHash?.(txHash, { expiresAtMs: Date.now() + 60_000 })
      // Every block in a slot carries the slot's start; with no wait, the slot before, so its round is out.
      const slotStart = Number(now()) - (Number(now()) % SLOT_S) - (wait === 0 ? SLOT_S : 0)
      place(stake, prize, true, def.wins, slotStart, wait === 0 ? 0 : Date.now() + LAND_MS)
      return { txHash, bet: game.bets }
    },
    // The winner's claim: it settles the bet and pays the main account at once.
    async settle() {
      if (!pending?.targetRound || Date.now() < roundAt(config, pending.targetRound))
        throw new WalletError("longShot.roundNotOut", "the pending bet's round is not out")
      const settling = pending.bet
      await sleep(CLAIM_MS)
      // A bet's batch that settled this bet first spent its nullifier: this settle reverts, as it would on chain.
      if (pending?.bet !== settling)
        throw new WalletError("tx.failed", "the bet was settled already")
      const result = settleBet()
      if (!result) throw new WalletError("longShot.noBetPending")
      return result
    },
    sweep: async () => 0n,
    async withdrawTreasury(amount, options) {
      await sleep(wait * 1_000)
      if (amount <= 0n || amount > game.treasury) throw new WalletError("longShot.overTreasury")
      game = { ...game, treasury: game.treasury - amount }
      const txHash = `0x${"ef".repeat(32)}`
      await options?.onTxHash?.(txHash, { expiresAtMs: Date.now() + 60_000 })
      return txHash
    },
    prepare: async () => undefined,
    history: async () => past,
  }
  const reveal = async (round: bigint): Promise<bigint> => {
    if (Date.now() < roundAt(config, round)) throw new WalletError("unknown", "round not published")
    if (pending?.targetRound !== round) throw new WalletError("unknown", "no bet on this round")
    return drawFor(pending.prize, pending.stake, pending.wins)
  }
  return { client, reveal }
}

/** The demo network's token, with no chain to read it from. */
const rowBase = async () => ({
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

export function longShotMock(name: string, query: URLSearchParams): DemoMock | undefined {
  const def = LONG_SHOT_MOCKS[name as LongShotMockName] as MockDef | undefined
  if (!def) return undefined
  const asked = Number(query.get("wait") ?? 20)
  const wait = asked === 0 ? 0 : Math.max(8, asked)
  const { client, reveal } = fakeLongShot(def, wait)
  return {
    connected: false,
    loaders: {
      longShotClient: () => client,
      longShotReveal: reveal,
      slotGrid: async () => ({ l1GenesisTime: 0, slotDuration: SLOT_S }),
      doublerRowBase: rowBase,
    },
    seed: async (session) => ({ longShot: mockLongShotFragment(session.page.config) }),
  }
}

/** The games list's records: two Long shots this build opens, one of an older class, and a doubler. */
async function seedGames(session: Session, config: Pick<WebWalletConfig, "l1ChainId">) {
  const [longShotClass, doublerClass] = await Promise.all([
    longShotClassId(),
    doublerClassId("classic"),
  ])
  const now = Date.now()
  const record = (game: number, classId: string, createdAt: number) => ({
    game: AztecAddress.fromNumberUnsafe(game).toString(),
    seed: bytesToBase64Url(Uint8Array.from({ length: 16 }, (_, i) => i * game)),
    classId,
    chainId: config.l1ChainId,
    rollupVersion: 1,
    createdAt,
  })
  await session.longShotGames?.put(record(4, longShotClass.toString(), now - 3 * 3_600_000))
  await session.longShotGames?.put(record(5, longShotClass.toString(), now - 4 * 86_400_000))
  await session.longShotGames?.put(record(6, new Fr(6n).toString(), now - 40 * 86_400_000))
  await session.doublerGames?.put(record(7, doublerClass.toString(), now - 2 * 86_400_000))
}

interface GameDef {
  /** Whether a new game opens or fails. */
  opens: boolean
  /** The page lists games this wallet opened. */
  games: boolean
}

const GAME_DEFS: Record<LongShotGameMockName, GameDef> = {
  open: { opens: true, games: false },
  failed: { opens: false, games: false },
  games: { opens: true, games: true },
}

export function longShotGameMock(name: string, query: URLSearchParams): DemoMock | undefined {
  const def = GAME_DEFS[name as LongShotGameMockName] as GameDef | undefined
  if (!def) return undefined
  const wait = Math.max(1, Number(query.get("wait") ?? 4))
  return {
    connected: false,
    balance: 2_500n * E,
    loaders: {
      doublerRowBase: rowBase,
      async longShotOpen(_game, save, options) {
        const seed = Uint8Array.from({ length: 16 }, (_, i) => i * 13)
        const created = {
          link: { secret: new Fr(7n), classId: new Fr(6n), chainId: 1, rollupVersion: 1, seed },
          game: AztecAddress.fromNumberUnsafe(8),
          shortFragment: encodeLinkFragment(LinkKind.LongShot, seed),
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
