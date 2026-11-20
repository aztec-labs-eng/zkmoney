import { describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { DoublerConfig, DoublerGame, PendingFlip } from "@obsidion/sdk"
import {
  doublerScene,
  flipLandsAt,
  flipOutcome,
  playablePot,
  POT_TTL_S,
  predictedLandsAt,
  roundAtOrAfter,
  revealedOutcome,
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

  it("reads a revealed side as this wallet's win or loss, paying the pot and the stake less the fee", () => {
    expect(revealedOutcome(placed, placed.heads, config)).toEqual({
      won: true,
      landedHeads: placed.heads,
      stake: placed.stake,
      payout: winPayout(placed.pot, config),
    })
    expect(revealedOutcome(placed, !placed.heads, config)).toMatchObject({ won: false, payout: 0n })
  })

  it("stakes the open pot, or once a pending flip's round is out, the pot its settle leaves", () => {
    const open = { game: game(), config, pending: undefined }
    expect(playablePot(open, undefined)).toBe(open.game.pot)
    expect(playablePot({ ...open, game: game({ pot: 0n }) }, undefined)).toBeUndefined()
    const flipping = { game: game({ stake: 40n * E }), config, pending: pending({ flip: 4n }) }
    expect(playablePot(flipping, undefined)).toBeUndefined()
    const lost = { flip: 4n, landedHeads: false, playerWon: false }
    expect(playablePot(flipping, lost)).toBe(flipping.game.pot + 40n * E)
    expect(playablePot(flipping, { ...lost, playerWon: true })).toBeUndefined()
    const funded = { ...flipping, game: game({ stake: 40n * E, treasury: config.seed }) }
    expect(playablePot(funded, { ...lost, playerWon: true })).toBe(config.seed)
    expect(playablePot(flipping, { ...lost, flip: 3n })).toBeUndefined()
  })

  it("predicts a bet's round from the slot proposers are building when it is sent", () => {
    const grid = { l1GenesisTime: Number(GENESIS), slotDuration: 72 }
    // Blocks carry the start of the slot they are built for: the next slot, or the one after once its window closes.
    const slotStart = GENESIS + 72n * 10n
    const early = Number(slotStart + 20n) * 1000
    expect(predictedLandsAt(config, grid, early)).toBe(
      roundAt(config, roundAtOrAfter(config, slotStart + 72n + config.settleDelay)),
    )
    const late = Number(slotStart + 60n) * 1000
    expect(predictedLandsAt(config, grid, late)).toBe(
      roundAt(config, roundAtOrAfter(config, slotStart + 144n + config.settleDelay)),
    )
  })

  it("lands a flip at its target round, and gives no time while its bet is landing", () => {
    expect(flipLandsAt({ config, pending: pending({ targetRound: 100n }) })).toBe(
      roundAt(config, 100n),
    )
    expect(flipLandsAt({ config, pending: pending({ betTimestamp: Number(GENESIS) }) })).toBe(
      undefined,
    )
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

  it("rests the coin while the bet proves, and tosses it once that bet is sent", () => {
    const proving = run([{ type: "played", flip: { ...placed, proving: true } }])
    expect(proving).toMatchObject({ view: "flip", flip: { proving: true } })
    expect(run([{ type: "sent", flip: 9n, predictedAt: 5 }], proving)).toEqual(proving)
    const sent = run([{ type: "sent", flip: placed.flip, predictedAt: 5 }], proving)
    expect(sent.flip).toEqual({ ...placed, predictedAt: 5 })
    expect(run([{ type: "sent", flip: placed.flip, predictedAt: 9 }], sent)).toEqual(sent)
    expect(run([{ type: "resume", flip: placed }], proving).flip?.proving).toBeUndefined()
  })

  it("never tosses or judges a closed result again while the chain still shows its flip pending", () => {
    const won = { won: true, landedHeads: true, stake: placed.stake, payout: 79n }
    const closed = run([
      { type: "played", flip: placed },
      { type: "outcome", flip: placed.flip, outcome: won },
      { type: "landed" },
      { type: "showPot" },
    ])
    expect(closed).toMatchObject({ view: "pot", flip: undefined, outcome: undefined })
    expect(run([{ type: "resume", flip: { ...placed, pot: 1n } }], closed)).toEqual(closed)
    const reopened = run([{ type: "reopen", flip: placed }], closed)
    expect(reopened).toMatchObject({ view: "result", flip: placed, outcome: won })
    const lost = { won: false, landedHeads: false, stake: placed.stake, payout: 0n }
    expect(run([{ type: "outcome", flip: placed.flip, outcome: lost }], reopened).outcome).toBe(won)
  })

  it("resumes a held flip without replacing it", () => {
    const flipping = run([{ type: "played", flip: placed }, { type: "showPot" }])
    expect(run([{ type: "resume", flip: { ...placed, pot: 1n } }], flipping)).toMatchObject({
      view: "flip",
      flip: { pot: placed.pot },
    })
  })

  it("takes a bet that failed after the coin went up back to the pot, with its code", () => {
    const flipping = run([
      { type: "open", pot: placed.pot },
      { type: "paying" },
      { type: "played", flip: placed },
    ])
    expect(run([{ type: "betFailed", flip: 9n, code: "tx.failed" }], flipping)).toEqual(flipping)
    expect(
      run([{ type: "betFailed", flip: placed.flip, code: "tx.failed" }], flipping),
    ).toMatchObject({
      view: "pot",
      flip: undefined,
      sheet: true,
      offered: placed.pot,
      error: "tx.failed",
    })
  })

  it("keeps the first side revealed for another player's flip", () => {
    const revealed = { flip: 4n, landedHeads: true, playerWon: false }
    const shown = run([{ type: "revealed", revealed }])
    expect(
      run([{ type: "revealed", revealed: { ...revealed, landedHeads: false } }], shown).revealed,
    ).toBe(revealed)
  })
})
