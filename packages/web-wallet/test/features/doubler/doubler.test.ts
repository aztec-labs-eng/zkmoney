import { describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { DoublerConfig, DoublerGame, PendingFlip } from "@obsidion/sdk"
import {
  doublerScene,
  flipLandsAt,
  flipOutcome,
  playablePot,
  potHold,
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
  variant: "classic",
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
  holder: AztecAddress.ZERO,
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
      potAfter: 80n * E,
    })
    expect(flipOutcome(placed, game({ flips: 4n, pot: 10n * E }), config)).toEqual({
      won: true,
      landedHeads: true,
      stake: 40n * E,
      payout: 79n * E,
      potAfter: 80n * E,
    })
    expect(flipOutcome(placed, game({ flips: 5n, pot: 10n * E }), config)).toBeUndefined()
  })

  it("reads a revealed side as this wallet's win or loss, paying the pot and the stake less the fee", () => {
    expect(revealedOutcome(placed, placed.heads, config)).toEqual({
      won: true,
      landedHeads: placed.heads,
      stake: placed.stake,
      payout: winPayout(placed.pot, config),
      potAfter: placed.pot + placed.stake,
    })
    expect(revealedOutcome(placed, !placed.heads, config)).toMatchObject({ won: false, payout: 0n })
  })

  it("stakes the open pot, or once a pending flip's round is out, the pot its settle leaves", () => {
    const open = {
      game: game(),
      config,
      pending: undefined,
      holding: false,
      maxTransfer: undefined,
      chainNow: 0,
    }
    expect(playablePot(open, undefined)).toBe(open.game.pot)
    expect(playablePot({ ...open, game: game({ pot: 0n }) }, undefined)).toBeUndefined()
    const flipping = {
      game: game({ stake: 40n * E }),
      config,
      pending: pending({ flip: 4n }),
      holding: false,
      maxTransfer: undefined,
      chainNow: 0,
    }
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
    const snapshot = {
      game: g,
      config,
      pending: undefined,
      holding: false,
      maxTransfer: undefined,
      chainNow: 0,
    }
    expect(doublerScene(snapshot, ends - 1)).toEqual({ kind: "open", pot: g.pot, endsAt: ends })
    expect(doublerScene(snapshot, ends)).toEqual({ kind: "expired" })
    expect(
      doublerScene(
        {
          game: game({ stake: g.pot }),
          config,
          pending: pending({ mine: false }),
          holding: false,
          maxTransfer: undefined,
          chainNow: 0,
        },
        ends + 1,
      ),
    ).toEqual({ kind: "pending", mine: false, landsAt: undefined })
  })

  it("shows no open pot, not an expired one, when a win left the treasury unable to reseed it", () => {
    const g = game({ pot: 0n })
    const snapshot = {
      game: g,
      config,
      pending: undefined,
      holding: false,
      maxTransfer: undefined,
      chainNow: 0,
    }
    expect(doublerScene(snapshot, 0)).toEqual({ kind: "empty" })
    expect(doublerScene(snapshot, Number(g.openedAt + POT_TTL_S) * 1000)).toEqual({ kind: "empty" })
  })
})

describe("a pot game", () => {
  const potConfig: DoublerConfig = { ...config, feeBps: 0n, variant: "pot" }
  const ME = AztecAddress.fromBigIntUnsafe(0xb1n)
  const THEM = AztecAddress.fromBigIntUnsafe(0xb2n)
  const snap = (
    over: Partial<DoublerGame>,
    rest: { pending?: PendingFlip; holding?: boolean } = {},
  ) => ({
    game: game(over),
    config: potConfig,
    pending: rest.pending,
    holding: rest.holding ?? false,
    maxTransfer: undefined,
    chainNow: 0,
  })
  const landed = (playerWon: boolean) => ({ flip: 3n, landedHeads: true, playerWon })

  it("pays no fee: a winning stake is worth the pot and the stake", () => {
    expect(winPayout(40n * E, potConfig)).toBe(80n * E)
  })

  it("never expires a player's pot, and counts the house's pot down", () => {
    const held = snap({ holder: THEM })
    expect(doublerScene(held, Number.MAX_SAFE_INTEGER)).toEqual({
      kind: "open",
      pot: held.game.pot,
      endsAt: undefined,
    })
    const ends = Number(held.game.openedAt + POT_TTL_S) * 1000
    expect(doublerScene(snap({}), ends)).toEqual({ kind: "expired" })
  })

  it("doubles the pot a settle leaves either way, and leaves the outcome to the history", () => {
    const flipping = snap({ stake: 40n * E }, { pending: pending() })
    expect(playablePot(flipping, landed(true))).toBe(80n * E)
    expect(playablePot(flipping, landed(false))).toBe(80n * E)
    expect(flipOutcome(placed, game({ flips: 4n, pot: 80n * E }), potConfig)).toBeUndefined()
    expect(revealedOutcome(placed, true, potConfig)).toMatchObject({ won: true, potAfter: 80n * E })
  })

  it("names who holds the pot, and when this wallet can withdraw it", () => {
    expect(potHold({ ...snap({}), config }, undefined)).toBeUndefined()
    expect(potHold(snap({}), undefined)).toEqual({ by: "house" })
    expect(potHold(snap({ holder: THEM }), undefined)).toEqual({ by: "player" })
    expect(potHold(snap({ holder: ME }, { holding: true }), undefined)).toEqual({
      by: "you",
      amount: 40n * E,
      withdraw: "now",
    })
    // A challenge in the air: held here, but not to withdraw until it lands.
    const challenged = snap(
      { holder: ME, stake: 40n * E },
      { pending: pending({ mine: false }), holding: true },
    )
    expect(potHold(challenged, undefined)).toEqual({
      by: "you",
      amount: 40n * E,
      withdraw: undefined,
    })
    // The challenger lost: the doubled pot stays here once the withdrawal settles that flip.
    expect(potHold(challenged, landed(false))).toEqual({
      by: "you",
      amount: 80n * E,
      withdraw: "settleFirst",
    })
    expect(potHold(challenged, landed(true))).toEqual({ by: "player" })
    // This wallet's own flip won: the doubled pot is its own once the withdrawal settles the flip.
    const mine = snap({ stake: 40n * E }, { pending: pending() })
    expect(potHold(mine, landed(true))).toEqual({
      by: "you",
      amount: 80n * E,
      withdraw: "settleFirst",
    })
    expect(potHold(mine, landed(false))).toEqual({ by: "house" })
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
    const outcome = { won: true, landedHeads: true, stake: 40n, payout: 79n, potAfter: 80n }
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
    const won = { won: true, landedHeads: true, stake: placed.stake, payout: 79n, potAfter: 80n }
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
    const lost = { won: false, landedHeads: false, stake: placed.stake, payout: 0n, potAfter: 80n }
    expect(run([{ type: "outcome", flip: placed.flip, outcome: lost }], reopened).outcome).toBe(won)
  })

  it("withdraws once at a time, and keeps what it withdrew or why it failed", () => {
    const withdrawing = run([{ type: "withdrawing" }])
    expect(withdrawing.withdrawing).toBe(true)
    expect(run([{ type: "withdrawing" }], withdrawing)).toBe(withdrawing)
    expect(run([{ type: "withdrawn", amount: 80n }], withdrawing)).toMatchObject({
      withdrawing: false,
      withdrawn: 80n,
    })
    const failed = run([{ type: "withdrawFailed", code: "tx.failed" }], withdrawing)
    expect(failed).toMatchObject({ withdrawing: false, withdrawError: "tx.failed" })
    expect(run([{ type: "withdrawing" }], failed).withdrawError).toBeUndefined()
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
