import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { WalletError } from "@obsidion/core/errors"
import {
  assertTreasuryWithdrawal,
  betMarkerNullifier,
  decodeFlipResult,
  flipHistory,
  gameNoteFields,
  headsFromSignature,
  potAfterSettle,
  roundAtOrAfter,
  roundPublishedAt,
  targetRound,
} from "../../../src/services/doubler/doublerGame.js"
import type { DoublerGame } from "../../../src/services/doubler/types.js"

const GENESIS = 1_727_521_075n
const GAME = AztecAddress.fromBigIntUnsafe(0x1234n)
const PLAYER = AztecAddress.fromBigIntUnsafe(0x5678n)
const HOLDER = AztecAddress.fromBigIntUnsafe(0x4321n)

type Limbs = [bigint, bigint, bigint]

// The six drand evmnet beacons of doubler_contract/src/test/vectors.nr. Its flips test wins 2 of the 6 on heads.
const BEACONS: { round: number; sigX: Limbs; sigY: Limbs }[] = [
  {
    round: 1000,
    sigX: [0x857d0a9559ddd216ca31a286f6a8ccn, 0x5996329504d3a56b482d9222bf7205n, 0x6fdn],
    sigY: [0x32c76dea88a777b39bcf3cac5fdbd6n, 0xf021aac2f13553fb164f62bc3a5can, 0xa12n],
  },
  {
    round: 1100,
    sigX: [0x7b65b06c1738f7bee5e4cb9426329en, 0x43fb43764b9e6318608a0799e0f65n, 0x6d1n],
    sigY: [0x213375ccb527d78fe54b15deee443en, 0x52bd977b912efd739677051f1b9cbfn, 0x1b77n],
  },
  {
    round: 1200,
    sigX: [0x939a80a1bf81fda412c070daee03b3n, 0x73f3ca2c77cf50ccb7f0ac2690cf77n, 0x3afn],
    sigY: [0x784d71289a92b4ae845a97731f95a3n, 0xe9284ae87bcd5f0ac5957ee7fc6dffn, 0x1e79n],
  },
  {
    round: 1300,
    sigX: [0xdd13abb9071174ea61c25f29e2d7e2n, 0x35f06fa1f423f74ecf82b23a4466f3n, 0x156dn],
    sigY: [0x1176975702ab714da8994ae13b6d38n, 0x6b83810e21515a2ac52c4c525c0a9bn, 0x14e5n],
  },
  {
    round: 1400,
    sigX: [0x4eb4ab943825a1268ff11a697d665bn, 0x7c480c065b0fd11b44e278838a6255n, 0x2ce6n],
    sigY: [0x583135211cc4ace7d920db81f0d46bn, 0xca83a9393210ad9731fe89e1205fd2n, 0x7ccn],
  },
  {
    round: 1500,
    sigX: [0x776a3e8e71cc9fc2c8f1aed5730849n, 0x51c66d6ac931ca4e8237884601f8b7n, 0x1a5en],
    sigY: [0xe93a278b9f2a42b2705b56113d1895n, 0x3bf4e347c9be8724ea53203664ade4n, 0x1a5en],
  },
]

function game(overrides: Partial<DoublerGame>): DoublerGame {
  return {
    pot: 100n,
    treasury: 1_000n,
    openedAt: 0n,
    stake: 100n,
    heads: true,
    player: PLAYER,
    flips: 4n,
    holder: AztecAddress.ZERO,
    ...overrides,
  }
}

function codeOf(run: () => unknown): string | undefined {
  try {
    run()
  } catch (error) {
    return error instanceof WalletError ? error.code : "not a WalletError"
  }
  return undefined
}

describe("doubler rounds", () => {
  it("takes the first round published at or after a time", () => {
    expect(roundAtOrAfter(GENESIS, GENESIS)).toBe(1n)
    expect(roundAtOrAfter(GENESIS, GENESIS + 1n)).toBe(2n)
    expect(roundAtOrAfter(GENESIS, GENESIS + 3n)).toBe(2n)
    expect(roundAtOrAfter(GENESIS, GENESIS + 4n)).toBe(3n)
  })

  it("never picks a round published before the time, nor skips one after it", () => {
    for (let t = GENESIS; t < GENESIS + 20n; t++) {
      const round = roundAtOrAfter(GENESIS, t)
      expect(roundPublishedAt(GENESIS, round)).toBeGreaterThanOrEqual(t)
      if (round > 1n) expect(roundPublishedAt(GENESIS, round - 1n)).toBeLessThan(t)
    }
  })

  it("refuses a time before genesis", () => {
    expect(codeOf(() => roundAtOrAfter(GENESIS, GENESIS - 1n))).toBe("invariant")
  })

  it("targets the round settleDelay after the bet's block", () => {
    const config = { drandGenesis: GENESIS, settleDelay: 36n }
    expect(targetRound(config, GENESIS + 100n)).toBe(roundAtOrAfter(GENESIS, GENESIS + 136n))
  })
})

describe("doubler coin", () => {
  it("lands heads on the same beacons as the contract", async () => {
    const heads = await Promise.all(BEACONS.map((b) => headsFromSignature(b.sigX, b.sigY)))
    expect(heads.filter(Boolean)).toHaveLength(2)
    expect(BEACONS.filter((_, i) => heads[i]).map((b) => b.round)).toEqual([1000, 1200])
  })

  it("keeps the bet marker nullifier", async () => {
    expect((await betMarkerNullifier(GAME, 3n)).toString()).toBe(
      "0x228f661d61eed91dd83d24c310df4e8fe5240d60a0592ad83e6c059b6fe7f853",
    )
    expect((await betMarkerNullifier(GAME, 4n)).equals(await betMarkerNullifier(GAME, 3n))).toBe(
      false,
    )
  })
})

describe("doubler flip result", () => {
  it("reads a loss: the stake joins the pot and the holder keeps it", () => {
    const before = game({})
    const after = game({ pot: 200n, stake: 0n, flips: 5n })
    expect(decodeFlipResult(before, after)).toEqual({
      flip: 4n,
      heads: false,
      won: false,
      pot: 200n,
    })
  })

  it("reads a win: the doubled pot passes to the player", () => {
    const before = game({})
    const after = game({ pot: 200n, stake: 0n, flips: 5n, holder: PLAYER })
    expect(decodeFlipResult(before, after)).toEqual({ flip: 4n, heads: true, won: true, pot: 200n })
  })

  it("refuses a game with no flip pending, or one the settle did not advance", () => {
    expect(codeOf(() => decodeFlipResult(game({ stake: 0n }), game({})))).toBe(
      "doubler.noFlipPending",
    )
    expect(codeOf(() => decodeFlipResult(game({}), game({ stake: 0n })))).toBe("invariant")
    expect(codeOf(() => decodeFlipResult(game({}), game({ flips: 5n })))).toBe("invariant")
  })
})

describe("doubler pot after settle", () => {
  it("doubles the pot whoever wins", () => {
    expect(potAfterSettle({ pot: 40n, stake: 40n })).toBe(80n)
  })
})

describe("doubler game note", () => {
  it("reads the Game struct's fields in order", () => {
    const items = [7n, 8n, 9n, 10n, 1n, PLAYER.toBigInt(), 11n, HOLDER.toBigInt()].map(
      (v) => new Fr(v),
    )
    const raw = gameNoteFields(items)
    expect(raw).toMatchObject({
      pot: 7n,
      treasury: 8n,
      opened_at: 9n,
      stake: 10n,
      heads: true,
      flips: 11n,
    })
    expect(raw.player.equals(PLAYER)).toBe(true)
    expect(raw.holder.equals(HOLDER)).toBe(true)
  })

  it("refuses a note of another shape", () => {
    expect(codeOf(() => gameNoteFields([new Fr(1n)]))).toBe("invariant")
  })
})

describe("doubler treasury withdrawal", () => {
  const ADMIN = AztecAddress.fromBigIntUnsafe(0x9abcn)
  const config = { admin: ADMIN }
  const treasury = { treasury: 1_000n }

  it("lets the admin take any part of the treasury, all of it included", () => {
    expect(codeOf(() => assertTreasuryWithdrawal(config, treasury, ADMIN, 1n))).toBeUndefined()
    expect(codeOf(() => assertTreasuryWithdrawal(config, treasury, ADMIN, 1_000n))).toBeUndefined()
  })

  it("refuses anyone but the admin", () => {
    expect(codeOf(() => assertTreasuryWithdrawal(config, treasury, PLAYER, 1n))).toBe(
      "doubler.notAdmin",
    )
  })

  it("refuses nothing, and more than the treasury", () => {
    expect(codeOf(() => assertTreasuryWithdrawal(config, treasury, ADMIN, 0n))).toBe(
      "doubler.overTreasury",
    )
    expect(codeOf(() => assertTreasuryWithdrawal(config, treasury, ADMIN, 1_001n))).toBe(
      "doubler.overTreasury",
    )
  })
})

describe("doubler flip history", () => {
  const OTHER = AztecAddress.fromBigIntUnsafe(0x9abcn)
  const open = (flips: bigint, pot: bigint, holder = AztecAddress.ZERO, treasury = 100n) =>
    game({ flips, pot, treasury, stake: 0n, player: AztecAddress.ZERO, holder })
  const bet = (
    flips: bigint,
    pot: bigint,
    heads: boolean,
    player = PLAYER,
    holder = AztecAddress.ZERO,
  ) => game({ flips, pot, treasury: 100n, stake: pot, heads, player, holder })

  it("pairs each bet with the state one flip on, newest first, and leaves a pending bet out", () => {
    // Flip 0 loses into the treasury's pot; flip 1 wins it for OTHER; flip 2 is pending.
    const states = [
      open(0n, 10n),
      bet(0n, 10n, true),
      open(1n, 20n),
      bet(1n, 20n, false, OTHER),
      open(2n, 40n, OTHER),
      bet(2n, 40n, true, PLAYER, OTHER),
    ]
    expect(flipHistory(states)).toEqual([
      { flip: 1n, heads: false, stake: 20n, won: true, potAfter: 40n, player: OTHER },
      { flip: 0n, heads: true, stake: 10n, won: false, potAfter: 20n, player: PLAYER },
    ])
  })

  it("reads a flip the next bet's batch settled, whose settled state was never kept", () => {
    // Flip 0 wins and flip 1 loses, each settled inside the next bet's batch: the next bet's state carries the pot and
    // holder its settle left.
    const states = [
      open(0n, 10n),
      bet(0n, 10n, true),
      bet(1n, 20n, false, OTHER, PLAYER),
      bet(2n, 40n, true, OTHER, PLAYER),
    ]
    expect(flipHistory(states).map(({ flip, won, potAfter }) => [flip, won, potAfter])).toEqual([
      [1n, false, 40n],
      [0n, true, 20n],
    ])
  })

  it("skips withdrawals between flips", () => {
    const states = [
      open(0n, 10n),
      bet(0n, 10n, true),
      open(1n, 20n, PLAYER),
      open(1n, 10n, AztecAddress.ZERO, 90n),
    ]
    expect(flipHistory(states)).toMatchObject([{ flip: 0n, won: true, potAfter: 20n }])
  })
})
