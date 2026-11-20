import { describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { HotPotatoState } from "@obsidion/sdk"
import {
  grabbable,
  holderTakes,
  hotPotatoClock,
  hotPotatoScene,
} from "../../../../src/features/doubler/hotPotato/hotPotato"

const E = 10n ** 18n
const NOW = 1_800_000_000_000

const state = (over: Partial<HotPotatoState> = {}, game: Partial<HotPotatoState["game"]> = {}) =>
  ({
    game: {
      pot: 13n * E,
      price: 2n * E,
      paid: 1n * E,
      holder: AztecAddress.fromNumberUnsafe(7),
      grabs: 2n,
      over: false,
      ...game,
    },
    config: {
      token: AztecAddress.ZERO,
      admin: AztecAddress.ZERO,
      seed: 10n * E,
      price: 1n * E,
      stepBps: 5_000n,
      feeBps: 500n,
      timer: 600n,
    },
    mine: false,
    opener: false,
    winnings: 0n,
    ...over,
  } satisfies HotPotatoState)

describe("hotPotatoScene", () => {
  it("waits for the first grab, and only then runs the clock", () => {
    expect(hotPotatoScene(state({}, { grabs: 0n }), NOW)).toEqual({ kind: "cold" })
    const deadline = BigInt(NOW / 1000 + 90)
    expect(hotPotatoScene(state({ deadline, mine: true }), NOW)).toEqual({
      kind: "ticking",
      endsAt: Number(deadline) * 1000,
      mine: true,
    })
  })

  it("holds the clock while the last grab's block is not found", () => {
    expect(hotPotatoScene(state(), NOW)).toEqual({ kind: "landing", mine: false })
  })

  it("runs out at the deadline itself", () => {
    const deadline = BigInt(NOW / 1000)
    expect(hotPotatoScene(state({ deadline }), NOW)).toEqual({ kind: "ranOut", mine: false })
    expect(grabbable(hotPotatoScene(state({ deadline }), NOW))).toBe(false)
  })

  it("follows chainTime when the chain is ahead of wall time", () => {
    const deadline = BigInt(NOW / 1000 + 600)
    const ahead = state({ deadline, chainTime: deadline - 90n })
    expect(hotPotatoClock(ahead, NOW)).toBe(Number(deadline - 90n) * 1000)
    expect(hotPotatoScene(ahead, NOW)).toEqual({
      kind: "ticking",
      endsAt: Number(deadline) * 1000,
      mine: false,
    })
    const expired = state({ deadline, chainTime: deadline + 5n, mine: true })
    expect(hotPotatoScene(expired, NOW)).toEqual({ kind: "ranOut", mine: true })
  })

  it("tells a settled game from a cancelled one", () => {
    expect(hotPotatoScene(state({ mine: true, winnings: 5n }, { over: true }), NOW)).toEqual({
      kind: "settled",
      mine: true,
      winnings: 5n,
    })
    expect(hotPotatoScene(state({}, { over: true, grabs: 0n }), NOW)).toEqual({
      kind: "cancelled",
    })
  })
})

describe("holderTakes", () => {
  it("is the pot less the opener's cut", () => {
    expect(holderTakes(state())).toBe(13n * E - (13n * E * 500n) / 10_000n)
  })
})
