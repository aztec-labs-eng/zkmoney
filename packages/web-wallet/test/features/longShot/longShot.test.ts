import { describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  longShotWins,
  type LongShotConfig,
  type LongShotGame,
  type PendingLongShot,
} from "@obsidion/sdk"
import {
  chancePercent,
  clampStake,
  defaultMultiple,
  defaultStake,
  longestShot,
  longShotAmount,
  longShotScene,
  nearMissGapPercent,
  playablePot,
  POT_TTL_S,
  potUnlocking,
  revealedOutcome,
  revealedShot,
  shotOutcome,
  shotPrize,
  shotStake,
  shotTerms,
  SLIDER_STEPS,
  sliderMultiple,
  sliderStep,
  stakeMaxMultiple,
  stakePresets,
  type PlacedShot,
} from "../../../src/features/longShot/longShot"
import {
  INITIAL_LONG_SHOT,
  longShotTransition,
  type LongShotFlowState,
} from "../../../src/features/longShot/LongShotScreen/longShotTransition"

const E = 10n ** 18n
const CENT = E / 100n

const config: LongShotConfig = {
  token: AztecAddress.ZERO,
  admin: AztecAddress.ZERO,
  seed: 10n * E,
  feeBps: 500n,
  minStake: CENT,
  drandGenesis: 1_727_521_075n,
  settleDelay: 30n,
}

const game = (over: Partial<LongShotGame> = {}): LongShotGame => ({
  pot: 10n * E,
  treasury: 0n,
  openedAt: 1_800_000_000n,
  stake: 0n,
  prize: 0n,
  player: AztecAddress.ZERO,
  bets: 3n,
  ...over,
})

const pending = (over: Partial<PendingLongShot> = {}): PendingLongShot => ({
  bet: 3n,
  pot: 10n * E,
  stake: 10n * CENT,
  prize: 10n * E,
  mine: true,
  ...over,
})

const placed: PlacedShot = { bet: 3n, pot: 10n * E, stake: 10n * CENT, prize: 10n * E }

describe("Long shot amounts, stakes, and odds", () => {
  it("shows an amount to four significant figures, never fewer than cents", () => {
    expect(longShotAmount(10n * E)).toBe("$10")
    expect(longShotAmount(951n * CENT)).toBe("$9.51")
    expect(longShotAmount(1_001n * (E / 100_000n))).toBe("$0.01001")
    expect(longShotAmount(CENT)).toBe("$0.01")
    expect(longShotAmount(1_234_560n * CENT)).toBe("$12,345.60")
  })

  it("offers up to four clean stake presets within [minStake, pot] and clamps chosen stakes", () => {
    const presets500 = stakePresets(500n * E, config)
    expect(presets500.length).toBe(4)
    expect(presets500.every((p) => p >= config.minStake && p <= 500n * E)).toBe(true)
    expect(defaultStake(500n * E, config)).toBe(presets500[1])
    expect(clampStake(0n, 10n * E, config)).toBe(config.minStake)
    expect(clampStake(50n * E, 10n * E, config)).toBe(10n * E)
    expect(clampStake(2n * E, 10n * E, config)).toBe(2n * E)
  })

  it("offers a shot up to the pot over the smallest stake, plus one, and caps by chosen stake", () => {
    expect(longestShot(10n * E, config)).toBe(1001)
    expect(stakeMaxMultiple(500n * E, 10n * E)).toBe(51)
    expect(potUnlocking(1000, config)).toBe(999n * CENT)
    expect(longestShot(potUnlocking(1000, config), config)).toBe(1000)
  })

  it("opens on 10x or the stake's maximum multiple when smaller", () => {
    expect(defaultMultiple(10n * E, E)).toBe(10)
    expect(defaultMultiple(10n * E, 5n * E)).toBe(3)
    expect(defaultMultiple(CENT, config)).toBe(2)
  })

  it("sizes prize independently for any stake and multiple, capped at the pot", () => {
    expect(shotPrize(500n * E, 10n * E, 5)).toBe(40n * E)
    expect(shotPrize(500n * E, 10n * E, 100)).toBe(500n * E)
    const stake = shotStake(10n * E, 1000, config)
    expect(stake).toBeGreaterThan(CENT)
    expect(Math.round(shotTerms(10n * E, stake, 10n * E, config).multiple)).toBe(1000)
    expect(shotStake(10n * E, 5000, config)).toBe(CENT)
    expect(shotStake(10n * E, 2, config)).toBe(10n * E)
  })

  it("states a chance as a percentage, to three significant figures", () => {
    expect(chancePercent(10n * E, 10n * E)).toBe("50%")
    expect(chancePercent(90n * E, 10n * E)).toBe("10%")
    expect(chancePercent(10n * E, CENT)).toBe("0.0999%")
  })

  it("pays the prize and stake less the cut of the prize, and flags partial vs whole pot", () => {
    expect(shotTerms(10n * E, 10n * E, 10n * E, config)).toEqual({
      multiple: 2,
      payout: 195n * (E / 10n),
      fee: 50n * CENT,
      wholePot: true,
      remainingPot: 0n,
    })
    expect(shotTerms(500n * E, 10n * E, 40n * E, config)).toEqual({
      multiple: 5,
      payout: 48n * E,
      fee: 2n * E,
      wholePot: false,
      remainingPot: 460n * E,
    })
  })

  it("flags near misses within 5% of the win arc edge", () => {
    const closeLoss = {
      won: false,
      pot: 500n * E,
      stake: 10n * E,
      prize: 90n * E,
      payout: 0n,
      landed: 0.125,
    }
    expect(nearMissGapPercent(closeLoss)).toBe(2.5)
    expect(nearMissGapPercent({ ...closeLoss, landed: 0.5 })).toBeUndefined()
    expect(nearMissGapPercent({ ...closeLoss, won: true, landed: 0.05 })).toBeUndefined()
  })

  it("runs the slider on a log scale from 2x to the max shot, both ends exact", () => {
    expect(sliderMultiple(0, 1001)).toBe(2)
    expect(sliderMultiple(SLIDER_STEPS, 1001)).toBe(1001)
    const middle = sliderMultiple(SLIDER_STEPS / 2, 1001)
    expect(middle).toBeGreaterThan(40)
    expect(middle).toBeLessThan(50)
    expect(sliderStep(2, 1001)).toBe(0)
    expect(sliderStep(1001, 1001)).toBe(SLIDER_STEPS)
    expect(sliderMultiple(sliderStep(100, 1001), 1001)).toBeCloseTo(100, -1)
    expect(sliderMultiple(500, 2)).toBe(2)
  })
})

describe("Long shot reads", () => {
  it("reads a bet's outcome off the game after it, and nothing before or past it", () => {
    expect(shotOutcome(placed, game({ bets: 3n, stake: placed.stake }), config)).toBeUndefined()
    expect(shotOutcome(placed, game({ bets: 4n, pot: placed.pot + placed.stake }), config)).toEqual(
      { won: false, pot: placed.pot, stake: placed.stake, prize: placed.prize, payout: 0n },
    )
    expect(shotOutcome(placed, game({ bets: 4n, pot: config.seed + 1n }), config)).toMatchObject({
      won: true,
      payout: shotTerms(placed.pot, placed.stake, placed.prize, config).payout,
    })
    expect(shotOutcome(placed, game({ bets: 5n }), config)).toBeUndefined()
  })

  it("lands a draw inside the chance's arc exactly when the bet wins", () => {
    const shot = pending({ pot: 500n * E, stake: 10n * E, prize: 90n * E })
    const span = shot.prize + shot.stake
    for (const draw of [0n, shot.stake - 1n, shot.stake, span - 1n, span * 7n + 3n]) {
      const revealed = revealedShot(shot, draw)
      expect(revealed.playerWon).toBe(longShotWins(draw, shot.prize, shot.stake))
      expect(revealed.landed < Number(shot.stake) / Number(span)).toBe(revealed.playerWon)
    }
  })

  it("reads a revealed draw as this wallet's win or loss", () => {
    const won = revealedShot(pending(), 0n)
    expect(revealedOutcome(placed, won, config)).toMatchObject({
      won: true,
      payout: shotTerms(placed.pot, placed.stake, placed.prize, config).payout,
    })
    const lost = revealedShot(pending(), placed.stake)
    expect(revealedOutcome(placed, lost, config)).toMatchObject({ won: false, payout: 0n })
  })

  it("stakes the open pot, or once a pending bet's round is out, the pot its settle leaves", () => {
    const open = { game: game(), config, pending: undefined }
    expect(playablePot(open, undefined)).toBe(open.game.pot)
    expect(playablePot({ ...open, game: game({ pot: 0n }) }, undefined)).toBeUndefined()
    const betting = {
      game: game({ stake: placed.stake, prize: placed.prize }),
      config,
      pending: pending({ bet: 4n }),
    }
    expect(playablePot(betting, undefined)).toBeUndefined()
    const lost = { bet: 4n, playerWon: false, landed: 0.5 }
    expect(playablePot(betting, lost)).toBe(betting.game.pot + placed.stake)
    expect(playablePot(betting, { ...lost, playerWon: true })).toBeUndefined()
    // Partial-pot win keeps `pot - prize` open even with zero treasury.
    const partial = {
      game: game({ pot: 500n * E, stake: 10n * E, prize: 90n * E }),
      config,
      pending: pending({ bet: 4n, pot: 500n * E, stake: 10n * E, prize: 90n * E }),
    }
    expect(playablePot(partial, { ...lost, playerWon: true })).toBe(410n * E)
    const funded = {
      ...betting,
      game: game({ stake: placed.stake, prize: placed.prize, treasury: config.seed }),
    }
    expect(playablePot(funded, { ...lost, playerWon: true })).toBe(config.seed)
    expect(playablePot(betting, { ...lost, bet: 3n })).toBeUndefined()
  })

  it("shows an open pot until its TTL, then expired, and a pending bet over both", () => {
    const g = game()
    const ends = Number(g.openedAt + POT_TTL_S) * 1000
    const snapshot = { game: g, config, pending: undefined }
    expect(longShotScene(snapshot, ends - 1)).toEqual({ kind: "open", pot: g.pot, endsAt: ends })
    expect(longShotScene(snapshot, ends)).toEqual({ kind: "expired" })
    expect(longShotScene({ ...snapshot, game: game({ pot: 0n }) }, 0)).toEqual({ kind: "expired" })
    expect(
      longShotScene(
        {
          game: game({ stake: placed.stake, prize: placed.prize }),
          config,
          pending: pending({ mine: false }),
        },
        ends + 1,
      ),
    ).toEqual({ kind: "pending", mine: false, landsAt: undefined })
  })
})

describe("longShotTransition", () => {
  const run = (events: Parameters<typeof longShotTransition>[1][], from = INITIAL_LONG_SHOT) =>
    events.reduce<LongShotFlowState>(longShotTransition, from)
  const offered = { pot: placed.pot, stake: placed.stake, prize: placed.prize, multiple: 101 }

  it("keeps the sheet and its terms while a play is paying", () => {
    const paying = run([{ type: "open", offered }, { type: "paying" }])
    expect(
      run([{ type: "close" }, { type: "open", offered: { ...offered, pot: 1n } }], paying),
    ).toEqual(paying)
  })

  it("offers the moved pot only once accepted", () => {
    const moved = run([{ type: "open", offered }, { type: "paying" }, { type: "moved", pot: 20n }])
    expect(moved).toMatchObject({ offered, moved: 20n, paying: false })
    const next = { pot: 20n, stake: 1n, prize: 20n, multiple: 21 }
    expect(run([{ type: "accept", offered: { ...next, pot: 30n } }], moved)).toEqual(moved)
    expect(run([{ type: "accept", offered: next }], moved)).toMatchObject({
      offered: next,
      moved: undefined,
    })
  })

  it("shows the result only for its own bet, and only once the needle landed", () => {
    const outcome = {
      won: true,
      pot: placed.pot,
      stake: placed.stake,
      prize: placed.prize,
      payout: 9n,
    }
    const spinning = run([{ type: "played", shot: placed }])
    expect(run([{ type: "outcome", bet: 9n, outcome }], spinning).outcome).toBeUndefined()
    expect(run([{ type: "landed" }], spinning).view).toBe("shot")
    const shown = run([{ type: "outcome", bet: 3n, outcome }, { type: "landed" }], spinning)
    expect(shown.view).toBe("result")
    expect(run([{ type: "showPot" }], shown)).toMatchObject({ view: "pot", shot: undefined })
  })

  it("rests the needle while the bet proves, and spins it once that bet is sent", () => {
    const proving = run([{ type: "played", shot: { ...placed, proving: true } }])
    expect(proving).toMatchObject({ view: "shot", shot: { proving: true } })
    expect(run([{ type: "sent", bet: 9n, predictedAt: 5 }], proving)).toEqual(proving)
    const sent = run([{ type: "sent", bet: placed.bet, predictedAt: 5 }], proving)
    expect(sent.shot).toEqual({ ...placed, predictedAt: 5 })
    expect(run([{ type: "resume", shot: placed }], proving).shot?.proving).toBeUndefined()
  })

  it("never spins or judges a closed result again while the chain still shows its bet pending", () => {
    const won = {
      won: true,
      pot: placed.pot,
      stake: placed.stake,
      prize: placed.prize,
      payout: 9n,
    }
    const closed = run([
      { type: "played", shot: placed },
      { type: "outcome", bet: placed.bet, outcome: won },
      { type: "landed" },
      { type: "showPot" },
    ])
    expect(closed).toMatchObject({ view: "pot", shot: undefined, outcome: undefined })
    expect(run([{ type: "resume", shot: placed }], closed)).toEqual(closed)
    const reopened = run([{ type: "reopen", shot: placed }], closed)
    expect(reopened).toMatchObject({ view: "result", shot: placed, outcome: won })
    const lost = { ...won, won: false, payout: 0n }
    expect(run([{ type: "outcome", bet: placed.bet, outcome: lost }], reopened).outcome).toBe(won)
  })

  it("takes a bet that failed after the needle spun back to its sheet, with its code", () => {
    const spinning = run([
      { type: "open", offered },
      { type: "paying" },
      { type: "played", shot: placed },
    ])
    expect(run([{ type: "betFailed", bet: 9n, code: "tx.failed" }], spinning)).toEqual(spinning)
    expect(
      run([{ type: "betFailed", bet: placed.bet, code: "tx.failed" }], spinning),
    ).toMatchObject({
      view: "pot",
      shot: undefined,
      sheet: true,
      offered,
      error: "tx.failed",
    })
    const resumed = run([{ type: "resume", shot: placed }])
    expect(run([{ type: "betFailed", bet: placed.bet, code: "tx.failed" }], resumed)).toMatchObject(
      {
        offered: { pot: placed.pot, stake: placed.stake, prize: placed.prize, multiple: 101 },
      },
    )
  })

  it("keeps the first draw revealed for another player's bet", () => {
    const revealed = { bet: 4n, playerWon: false, landed: 0.5 }
    const shown = run([{ type: "revealed", revealed }])
    expect(
      run([{ type: "revealed", revealed: { ...revealed, landed: 0.1 } }], shown).revealed,
    ).toBe(revealed)
  })
})
