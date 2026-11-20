import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { WalletError } from "@obsidion/core/errors"
import {
  assertBet,
  assertStake,
  assertTreasuryWithdrawal,
  betHistory,
  decodeBetResult,
  drawFromSignature,
  gameNoteFields,
  maxMultiple,
  maxMultipleForStake,
  multipleOf,
  potAfterSettle,
  prizeForMultiple,
  revealLongShotDraw,
  stakeForMultiple,
  winnerPayout,
  wins,
} from "../../../src/services/longShot/longShotGame.js"
import type { LongShotGame } from "../../../src/services/longShot/types.js"

const PLAYER = AztecAddress.fromBigIntUnsafe(0x5678n)
const CENT = 10n ** 16n
const DOLLAR = 10n ** 18n

type Limbs = [bigint, bigint, bigint]

// The six drand evmnet beacons of long_shot_contract/src/test/vectors.nr, and the draw the contract's
// `draws_match_the_sdk` test pins for each.
const BEACONS: { sigX: Limbs; sigY: Limbs; draw: bigint }[] = [
  {
    sigX: [0x857d0a9559ddd216ca31a286f6a8ccn, 0x5996329504d3a56b482d9222bf7205n, 0x6fdn],
    sigY: [0x32c76dea88a777b39bcf3cac5fdbd6n, 0xf021aac2f13553fb164f62bc3a5can, 0xa12n],
    draw: 0xec2f66b19a220ae1386cae6f50ef8cd0n,
  },
  {
    sigX: [0x7b65b06c1738f7bee5e4cb9426329en, 0x43fb43764b9e6318608a0799e0f65n, 0x6d1n],
    sigY: [0x213375ccb527d78fe54b15deee443en, 0x52bd977b912efd739677051f1b9cbfn, 0x1b77n],
    draw: 0x2ba1a135e0bd67b06a9339b85abd033an,
  },
  {
    sigX: [0x939a80a1bf81fda412c070daee03b3n, 0x73f3ca2c77cf50ccb7f0ac2690cf77n, 0x3afn],
    sigY: [0x784d71289a92b4ae845a97731f95a3n, 0xe9284ae87bcd5f0ac5957ee7fc6dffn, 0x1e79n],
    draw: 0x3870bb14270928b6c9fdd9d78f57fcean,
  },
  {
    sigX: [0xdd13abb9071174ea61c25f29e2d7e2n, 0x35f06fa1f423f74ecf82b23a4466f3n, 0x156dn],
    sigY: [0x1176975702ab714da8994ae13b6d38n, 0x6b83810e21515a2ac52c4c525c0a9bn, 0x14e5n],
    draw: 0x6678396a98e863f3e5e608ee7c812b8fn,
  },
  {
    sigX: [0x4eb4ab943825a1268ff11a697d665bn, 0x7c480c065b0fd11b44e278838a6255n, 0x2ce6n],
    sigY: [0x583135211cc4ace7d920db81f0d46bn, 0xca83a9393210ad9731fe89e1205fd2n, 0x7ccn],
    draw: 0x1bf56912ac2da82fd9c13c304124fb77n,
  },
  {
    sigX: [0x776a3e8e71cc9fc2c8f1aed5730849n, 0x51c66d6ac931ca4e8237884601f8b7n, 0x1a5en],
    sigY: [0xe93a278b9f2a42b2705b56113d1895n, 0x3bf4e347c9be8724ea53203664ade4n, 0x1a5en],
    draw: 0x3169007ddbd6c41effc816e3626c77b5n,
  },
]

function game(overrides: Partial<LongShotGame>): LongShotGame {
  return {
    pot: 1000n,
    treasury: 99_000n,
    openedAt: 1n,
    stake: 0n,
    prize: 0n,
    player: AztecAddress.ZERO,
    bets: 0n,
    ...overrides,
  }
}

describe("Long shot draws", () => {
  it("draws what the contract draws from each beacon", async () => {
    for (const { sigX, sigY, draw } of BEACONS) {
      expect(await drawFromSignature(sigX, sigY)).toBe(draw)
    }
  })

  it("reveals a published round's draw before any settle", async () => {
    const { sigX, sigY, draw } = BEACONS[4]!
    const coordinate = ([l0, l1, l2]: Limbs) =>
      (l0 + (l1 << 120n) + (l2 << 240n)).toString(16).padStart(64, "0")
    const relay = (async () =>
      new Response(
        JSON.stringify({ round: 1400, signature: coordinate(sigX) + coordinate(sigY) }),
      )) as typeof fetch
    expect(await revealLongShotDraw(1400n, relay)).toBe(draw)
  })

  it("wins exactly stake of every pot + stake draws", () => {
    let won = 0
    for (let draw = 0n; draw < 1017n; draw++) if (wins(5n * 1017n + draw, 1000n, 17n)) won++
    expect(won).toBe(17)
    expect(wins(16n, 1000n, 17n)).toBe(true)
    expect(wins(17n, 1000n, 17n)).toBe(false)
  })

  it("lands a 5101x shot on the beacon whose draw 5101 divides, as the contract's test does", () => {
    const draw = BEACONS[4]!.draw
    expect(wins(draw, 5100n, 1n)).toBe(true)
    expect(wins(draw, 1000n, 17n)).toBe(true)
    expect(wins(draw, 1000n, 16n)).toBe(false)
  })
})

describe("Long shot odds", () => {
  it("prices a stake as the multiple (pot + stake) / stake", () => {
    expect(multipleOf(10n * DOLLAR, 10n * DOLLAR)).toBe(2)
    expect(multipleOf(10n * DOLLAR, CENT)).toBe(1001)
    expect(maxMultiple(10n * DOLLAR, CENT)).toBe(1001)
    expect(maxMultiple(DOLLAR, CENT)).toBe(101)
  })

  it("finds the stake for a multiple, never a longer shot than asked", () => {
    const pot = 10n * DOLLAR
    for (const m of [2, 10, 100, 1000]) {
      const stake = stakeForMultiple(pot, m, CENT)
      expect(multipleOf(pot, stake)).toBeLessThanOrEqual(m)
      expect(multipleOf(pot, stake)).toBeCloseTo(m, 6)
    }
    expect(stakeForMultiple(pot, 2, CENT)).toBe(pot)
    expect(stakeForMultiple(pot, 1000, CENT)).toBe(10_010_010_010_010_011n)
  })

  it("holds a stake between the minimum and the pot", () => {
    expect(stakeForMultiple(DOLLAR, 1000, CENT)).toBe(CENT)
    expect(stakeForMultiple(DOLLAR, 1.5, CENT)).toBe(DOLLAR)
    expect(() => stakeForMultiple(DOLLAR, 1, CENT)).toThrow(WalletError)
  })

  it("refuses a stake or prize the contract would refuse", () => {
    const config = { minStake: CENT }
    expect(() => assertStake(config, DOLLAR, CENT)).not.toThrow()
    expect(() => assertStake(config, DOLLAR, DOLLAR)).not.toThrow()
    expect(() => assertBet(config, 500n * DOLLAR, DOLLAR, 9n * DOLLAR)).not.toThrow()
    expect(() => assertStake(config, DOLLAR, CENT - 1n)).toThrow(
      expect.objectContaining({ code: "longShot.stakeBelowMinimum" }),
    )
    expect(() => assertStake(config, DOLLAR, DOLLAR + 1n)).toThrow(
      expect.objectContaining({ code: "longShot.stakeAbovePot" }),
    )
    expect(() => assertBet(config, 10n * DOLLAR, 2n * DOLLAR, DOLLAR)).toThrow(
      expect.objectContaining({ code: "longShot.invalidTerms" }),
    )
    expect(() => assertBet(config, 10n * DOLLAR, DOLLAR, 11n * DOLLAR)).toThrow(
      expect.objectContaining({ code: "longShot.invalidTerms" }),
    )
  })

  it("computes independent prize and max multiple for a chosen stake up to the pot", () => {
    const pot = 500n * DOLLAR
    expect(maxMultipleForStake(pot, 10n * DOLLAR)).toBe(51)
    expect(prizeForMultiple(DOLLAR, 10, pot)).toBe(9n * DOLLAR)
    expect(prizeForMultiple(10n * DOLLAR, 100, pot)).toBe(pot)
    expect(prizeForMultiple(DOLLAR, 2, pot)).toBe(DOLLAR)
  })
})

describe("Long shot settles", () => {
  const config = { seed: 1000n, feeBps: 500n, minStake: 10n }

  it("pays the prize and the stake less the cut of the prize", () => {
    expect(winnerPayout(5100n, 1n, 500n)).toBe(5101n - 255n)
    expect(winnerPayout(279n, 31n, 500n)).toBe(279n + 31n - 13n)
  })

  it("updates the pot after a loss, a partial-pot win, a dust win, and a full-pot win", () => {
    const full = game({ stake: 17n, prize: 1000n, player: PLAYER })
    expect(potAfterSettle(full, config, false)).toBe(1017n)
    expect(potAfterSettle(full, config, true)).toBe(1000n)
    expect(potAfterSettle({ ...full, treasury: 900n }, config, true)).toBe(0n)
    expect(potAfterSettle({ ...full, treasury: 950n }, config, true)).toBe(1000n)

    const partial = game({ stake: 31n, prize: 279n, player: PLAYER })
    expect(potAfterSettle(partial, config, true)).toBe(721n)
    expect(potAfterSettle(partial, config, false)).toBe(1031n)

    const dust = game({ stake: 22n, prize: 995n, player: PLAYER })
    expect(potAfterSettle(dust, config, true)).toBe(1000n)
  })

  it("reads a win and a loss off the game before and after", () => {
    const before = game({ stake: 17n, prize: 1000n, player: PLAYER, bets: 3n })
    const lost = decodeBetResult(before, game({ pot: 1017n, bets: 4n }), 500n)
    expect(lost).toEqual({ bet: 3n, pot: 1000n, stake: 17n, prize: 1000n, won: false, payout: 0n })
    const won = decodeBetResult(before, game({ treasury: 98_050n, bets: 4n }), 500n)
    expect(won).toEqual({
      bet: 3n,
      pot: 1000n,
      stake: 17n,
      prize: 1000n,
      won: true,
      payout: 967n,
    })
    expect(() => decodeBetResult(game({}), game({ bets: 1n }), 500n)).toThrow(
      expect.objectContaining({ code: "longShot.noBetPending" }),
    )
  })

  it("lists settled bets newest first, with the next bet's state standing in for a settle it swallowed", () => {
    const states = [
      game({}),
      game({ stake: 16n, prize: 1000n, player: PLAYER }),
      game({ pot: 1016n, bets: 1n, stake: 1n, prize: 1016n, player: PLAYER }),
      game({ pot: 1000n, treasury: 98_050n, bets: 2n }),
      game({ pot: 1000n, treasury: 98_050n, bets: 2n, stake: 10n, prize: 90n, player: PLAYER }),
    ]
    const past = betHistory(states, 500n)
    expect(
      past.map(({ bet, pot, stake, prize, won, payout, potAfter }) => ({
        bet,
        pot,
        stake,
        prize,
        won,
        payout,
        potAfter,
      })),
    ).toEqual([
      {
        bet: 1n,
        pot: 1016n,
        stake: 1n,
        prize: 1016n,
        won: true,
        payout: 1017n - 50n,
        potAfter: 1000n,
      },
      {
        bet: 0n,
        pot: 1000n,
        stake: 16n,
        prize: 1000n,
        won: false,
        payout: 0n,
        potAfter: 1016n,
      },
    ])
  })

  it("reads a Game note's seven fields in order", () => {
    const raw = gameNoteFields([1n, 2n, 3n, 4n, 9n, PLAYER.toBigInt(), 5n].map((v) => new Fr(v)))
    expect(raw).toMatchObject({
      pot: 1n,
      treasury: 2n,
      opened_at: 3n,
      stake: 4n,
      prize: 9n,
      bets: 5n,
    })
    expect(raw.player.equals(PLAYER)).toBe(true)
    expect(() => gameNoteFields([new Fr(1n)])).toThrow(WalletError)
  })

  it("lets only the admin withdraw, and no more than the treasury", () => {
    const config = { admin: PLAYER }
    expect(() => assertTreasuryWithdrawal(config, { treasury: 10n }, PLAYER, 10n)).not.toThrow()
    expect(() =>
      assertTreasuryWithdrawal(config, { treasury: 10n }, AztecAddress.ZERO, 1n),
    ).toThrow(expect.objectContaining({ code: "longShot.notAdmin" }))
    for (const amount of [0n, 11n]) {
      expect(() => assertTreasuryWithdrawal(config, { treasury: 10n }, PLAYER, amount)).toThrow(
        expect.objectContaining({ code: "longShot.overTreasury" }),
      )
    }
  })
})
