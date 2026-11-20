import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { poseidon2HashWithSeparator } from "@aztec-labs/foundation/crypto/poseidon"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { siloNullifier } from "@aztec-labs/stdlib/hash"
import {
  assertHotPotatoParams,
  deadlineOf,
  gameNoteFields,
  grabHistory,
  grabMarkerNullifier,
  holderPayout,
  hotPotatoRefusal,
  MAX_FEE_BPS,
  MAX_STEP_BPS,
  MAX_TIMER,
  MIN_TIMER,
  nextPrice,
  potFee,
} from "../../../src/services/hotPotato/hotPotatoGame.js"
import type { HotPotatoGame } from "../../../src/services/hotPotato/types.js"

const ALICE = AztecAddress.fromBigIntUnsafe(0xa11cen)
const BOB = AztecAddress.fromBigIntUnsafe(0xb0bn)
const config = { stepBps: 1_000n, feeBps: 500n, timer: 600n }

function state(over: Partial<HotPotatoGame>): HotPotatoGame {
  return {
    pot: 500n,
    price: 1_000n,
    paid: 0n,
    holder: AztecAddress.ZERO,
    grabs: 0n,
    over: false,
    ...over,
  }
}

describe("hot potato price", () => {
  it("raises the price by the step, rounding down as the contract does", () => {
    expect(nextPrice(config, 1_000n)).toBe(1_100n)
    expect(nextPrice(config, 1_100n)).toBe(1_210n)
    expect(nextPrice(config, 1_210n)).toBe(1_331n)
    expect(nextPrice(config, 9n)).toBe(9n)
  })

  it("keeps a flat price with no step, and doubles it at the cap", () => {
    expect(nextPrice({ stepBps: 0n }, 1_000n)).toBe(1_000n)
    expect(nextPrice({ stepBps: MAX_STEP_BPS }, 1_000n)).toBe(2_000n)
  })
})

describe("hot potato payout", () => {
  it("pays the holder the pot less the opener's cut", () => {
    expect(potFee(3_810n, config)).toBe(190n)
    expect(holderPayout(3_810n, config)).toBe(3_620n)
  })

  it("pays the whole pot with no fee", () => {
    expect(holderPayout(2_000n, { feeBps: 0n })).toBe(2_000n)
  })
})

describe("hot potato timer", () => {
  it("runs the timer from the timestamp of the block holding the last grab", () => {
    expect(deadlineOf(config, 1_700_000_000n)).toBe(1_700_000_600n)
  })
})

describe("hot potato grab marker", () => {
  it("keeps the contract's grab nullifier", async () => {
    // grab_nullifier(3) in hot_potato's test::grabs::grab_nullifier_vector.
    expect((await poseidon2HashWithSeparator([new Fr(3n)], 0x48504752)).toString()).toBe(
      "0x2a169fc9cee9cc21f0c9dc3de71139a25b56ab040fc383ed0fd9d2f344c1d5b4",
    )
  })

  it("silos the marker by the game, so each game has its own", async () => {
    const game = AztecAddress.fromBigIntUnsafe(0x9a3en)
    const marker = await poseidon2HashWithSeparator([new Fr(3n)], 0x48504752)
    expect((await grabMarkerNullifier(game, 3n)).equals(await siloNullifier(game, marker))).toBe(
      true,
    )
    const other = await grabMarkerNullifier(AztecAddress.fromBigIntUnsafe(0x07e7n), 3n)
    expect(other.equals(await grabMarkerNullifier(game, 3n))).toBe(false)
  })
})

describe("hot potato terms", () => {
  const ok = { seed: 0n, price: 1n, stepBps: 1_000n, feeBps: 500n, timer: 600n }

  it("takes the contract's bounds, both ends included", () => {
    expect(() => assertHotPotatoParams(ok)).not.toThrow()
    expect(() => assertHotPotatoParams({ ...ok, timer: MIN_TIMER })).not.toThrow()
    expect(() => assertHotPotatoParams({ ...ok, timer: MAX_TIMER })).not.toThrow()
    expect(() => assertHotPotatoParams({ ...ok, feeBps: MAX_FEE_BPS, stepBps: 0n })).not.toThrow()
  })

  it.each([
    ["a free potato", { price: 0n }],
    ["a timer under the floor", { timer: MIN_TIMER - 1n }],
    ["a timer over a day", { timer: MAX_TIMER + 1n }],
    ["a fee over half the pot", { feeBps: MAX_FEE_BPS + 1n }],
    ["a step over +100%", { stepBps: MAX_STEP_BPS + 1n }],
    ["a negative seed", { seed: -1n }],
  ])("refuses %s", (_, change) => {
    expect(() => assertHotPotatoParams({ ...ok, ...change })).toThrow(
      expect.objectContaining({ code: "hotPotato.invalidTerms" }),
    )
  })
})

describe("hot potato game note", () => {
  it("reads the Game struct's fields in order", () => {
    const raw = gameNoteFields([
      new Fr(2_600n),
      new Fr(1_210n),
      new Fr(1_100n),
      BOB.toField(),
      new Fr(2n),
      new Fr(1n),
    ])
    expect(raw).toEqual({
      pot: 2_600n,
      price: 1_210n,
      paid: 1_100n,
      holder: BOB,
      grabs: 2n,
      over: true,
    })
  })

  it("refuses a note of another shape", () => {
    expect(() => gameNoteFields([new Fr(1n)])).toThrow(
      expect.objectContaining({ code: "invariant" }),
    )
  })
})

describe("hot potato history", () => {
  it("lists each grab once, newest first, with what its holder paid", () => {
    const states = [
      state({}),
      state({ pot: 1_500n, price: 1_100n, paid: 1_000n, holder: ALICE, grabs: 1n }),
      state({ pot: 2_600n, price: 1_210n, paid: 1_100n, holder: BOB, grabs: 2n }),
      // The settle rewrites the last state with `over` set.
      state({ pot: 2_600n, price: 1_210n, paid: 1_100n, holder: BOB, grabs: 2n, over: true }),
    ]
    expect(grabHistory(states)).toEqual([
      { grab: 1n, paid: 1_100n, holder: BOB },
      { grab: 0n, paid: 1_000n, holder: ALICE },
    ])
  })

  it("is empty before the first grab, and after a cancel", () => {
    expect(grabHistory([state({}), state({ over: true })])).toEqual([])
  })
})

describe("hot potato refusals", () => {
  it.each([
    ["Assertion failed: price moved", "hotPotato.priceMoved"],
    ["Assertion failed: game moved", "hotPotato.priceMoved"],
    ["Assertion failed: timer ran out", "hotPotato.timerRanOut"],
    ["Invalid tx: Invalid expiration timestamp", "hotPotato.timerRanOut"],
    ["Assertion failed: timer still running", "hotPotato.timerRunning"],
    ["Assertion failed: game over", "hotPotato.over"],
    ["Assertion failed: nobody grabbed", "hotPotato.noHolder"],
    ["Assertion failed: someone grabbed", "hotPotato.grabbed"],
    ["Assertion failed: only admin", "hotPotato.notAdmin"],
    ["Assertion failed: Balance too low", "hotPotato.balanceTooLow"],
    ["Assertion failed: allowance exhausted", "hotPotato.allowanceExhausted"],
    ["Assertion failed: Gas settings exceed whitelist max_fee", "hotPotato.feesTooHigh"],
    ["Assertion failed: insufficient fee payer balance", "hotPotato.sponsorshipPaused"],
    ["Circuit execution failed: The gas used exceeds the gas limits", "tx.overGasLimit"],
  ])("reads %s as %s", (message, code) => {
    expect(hotPotatoRefusal(new Error(message))).toMatchObject({ code })
  })

  it("reads a refusal wrapped in an error cause", () => {
    const wrapped = new Error("sendTx failed", {
      cause: new Error("Assertion failed: Balance too low"),
    })
    expect(hotPotatoRefusal(wrapped)).toMatchObject({ code: "hotPotato.balanceTooLow" })
  })

  it("keeps an existing WalletError as-is", () => {
    const existing = hotPotatoRefusal(new Error("Assertion failed: price moved"))
    expect(hotPotatoRefusal(existing)).toBe(existing)
  })

  it("passes any other failure through", () => {
    const error = new Error("node unreachable")
    expect(hotPotatoRefusal(error)).toBe(error)
  })
})
