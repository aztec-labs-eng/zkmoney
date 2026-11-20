import { describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { DoublerConfig, DoublerGame, PendingFlip } from "@obsidion/sdk"
import {
  doublerScene,
  flipLandsAt,
  flipOutcome,
  POT_TTL_S,
  roundAt,
  winPayout,
  type PlacedFlip,
} from "../../../src/features/doubler/doubler"
import {
  doublerTransition,
  INITIAL_DOUBLER,
  type DoublerFlowState,
} from "../../../src/features/doubler/DoublerScreen/doublerTransition"

const E = 10n ** 18n
const GENESIS = 1_727_521_075n

const config: DoublerConfig = {
  token: AztecAddress.ZERO,
  admin: AztecAddress.ZERO,
  seed: 10n * E,
  feeBps: 250n,
  drandGenesis: GENESIS,
  settleDelay: 30n,
}

const game = (over: Partial<DoublerGame> = {}): DoublerGame => ({
  pot: 40n * E,
  treasury: 0n,
  openedAt: 1_800_000_000n,
  stake: 0n,
  heads: false,
  player: AztecAddress.ZERO,
  flips: 3n,
  ...over,
})

const pending = (over: Partial<PendingFlip> = {}): PendingFlip => ({
  flip: 3n,
  stake: 40n * E,
  heads: true,
  mine: true,
  ...over,
})

const placed: PlacedFlip = { flip: 3n, pot: 40n * E, stake: 40n * E, heads: true }

describe("doubler reads", () => {
  it("pays the pot and the stake less the cut of the pot", () => {
    expect(winPayout(40n * E, config)).toBe(79n * E)
  })

  it("reads a flip's outcome off the game after it, and nothing before or past it", () => {
    expect(flipOutcome(placed, game({ flips: 3n, stake: 40n * E }), config)).toBeUndefined()
    expect(flipOutcome(placed, game({ flips: 4n, pot: 80n * E }), config)).toEqual({
      won: false,
      landedHeads: false,
      stake: 40n * E,
      payout: 0n,
    })
    expect(flipOutcome(placed, game({ flips: 4n, pot: 10n * E }), config)).toEqual({
      won: true,
      landedHeads: true,
      stake: 40n * E,
      payout: 79n * E,
    })
    expect(flipOutcome(placed, game({ flips: 5n, pot: 10n * E }), config)).toBeUndefined()
  })

  it("lands a flip at its target round, else the round its bet time gives", () => {
    const at = roundAt(config, 100n)
    expect(flipLandsAt({ config, pending: pending({ targetRound: 100n }) })).toBe(at)
    // Round 100 is published at genesis + 297 s: a bet 30 s before lands on it.
    const bet = GENESIS + 297n - 30n
    expect(flipLandsAt({ config, pending: pending({ betTimestamp: Number(bet) }) })).toBe(at)
    expect(flipLandsAt({ config, pending: pending() }, Number(bet) * 1000)).toBe(at)
    expect(flipLandsAt({ config, pending: pending() })).toBeUndefined()
    expect(flipLandsAt({ config, pending: undefined })).toBeUndefined()
  })

  it("shows an open pot until its TTL, then expired, and a pending flip over both", () => {
    const g = game()
    const ends = Number(g.openedAt + POT_TTL_S) * 1000
    const snapshot = { game: g, config, pending: undefined }
    expect(doublerScene(snapshot, ends - 1)).toEqual({ kind: "open", pot: g.pot, endsAt: ends })
    expect(doublerScene(snapshot, ends)).toEqual({ kind: "expired" })
    expect(doublerScene({ ...snapshot, game: game({ pot: 0n }) }, 0)).toEqual({ kind: "expired" })
    expect(
      doublerScene(
        { game: game({ stake: g.pot }), config, pending: pending({ mine: false }) },
        ends + 1,
      ),
    ).toEqual({ kind: "pending", mine: false, landsAt: undefined })
  })
})

describe("doublerTransition", () => {
  const run = (events: Parameters<typeof doublerTransition>[1][], from = INITIAL_DOUBLER) =>
    events.reduce<DoublerFlowState>(doublerTransition, from)

  it("keeps the sheet and its side while a play is paying", () => {
    const paying = run([{ type: "open", pot: 40n }, { type: "paying" }])
    expect(run([{ type: "close" }, { type: "pick", heads: false }], paying)).toEqual(paying)
  })

  it("offers a moved pot only once accepted", () => {
    const moved = run([{ type: "open", pot: 40n }, { type: "paying" }, { type: "moved", pot: 80n }])
    expect(moved).toMatchObject({ offered: 40n, moved: 80n, paying: false })
    expect(run([{ type: "accept" }], moved)).toMatchObject({ offered: 80n, moved: undefined })
  })

  it("shows the result only for its own flip, and only once the coin landed", () => {
    const outcome = { won: true, landedHeads: true, stake: 40n, payout: 79n }
    const flipping = run([{ type: "played", flip: placed }])
    expect(run([{ type: "outcome", flip: 9n, outcome }], flipping).outcome).toBeUndefined()
    expect(run([{ type: "landed" }], flipping).view).toBe("flip")
    const shown = run([{ type: "outcome", flip: 3n, outcome }, { type: "landed" }], flipping)
    expect(shown.view).toBe("result")
    expect(run([{ type: "showPot" }], shown)).toMatchObject({ view: "pot", flip: undefined })
  })

  it("resumes a held flip without losing its send time", () => {
    const flipping = run([{ type: "played", flip: { ...placed, at: 5 } }, { type: "showPot" }])
    expect(run([{ type: "resume", flip: placed }], flipping)).toMatchObject({
      view: "flip",
      flip: { at: 5 },
    })
  })
})
