/** The past-user check's transition: each step moves only from the one before it. */
import { describe, expect, it } from "vitest"
import {
  pastUserOutcome,
  pastUserPickFree,
  pastUserReducer,
  type PastUserEvent,
  type PastUserState,
  type PastUserVerified,
} from "../../src/registration/pastUser"

const OLD = `0x3f${"00".repeat(17)}a91c` as const
const run = (...events: PastUserEvent[]) =>
  events.reduce(pastUserReducer, { step: "connect" } as PastUserState)

describe("past-user check", () => {
  it("holds a failed step and moves no further", () => {
    const state = run(
      { type: "connected", account: OLD },
      { type: "failed", error: "pastUser.unsigned" },
      { type: "signed" },
    )
    expect(state).toEqual({ step: "sign", account: OLD, error: "pastUser.unsigned" })
  })

  it("ends a blocked check on its wallet, which no later step moves, until it starts over", () => {
    const blocked = run({ type: "connected", account: OLD }, { type: "ended", step: "blocked" })
    expect(blocked).toEqual({ step: "blocked", account: OLD })
    expect(pastUserReducer(blocked, { type: "signed" })).toEqual(blocked)
    expect(pastUserReducer(blocked, { type: "confirmed" })).toEqual(blocked)
    expect(pastUserReducer(blocked, { type: "reset" })).toEqual({ step: "connect" })
  })

  it("ignores a step out of order, and starts over for a new wallet", () => {
    expect(run({ type: "confirmed" }).step).toBe("connect")
    expect(run({ type: "connected", account: OLD }, { type: "confirmed" }).step).toBe("sign")
    const failed = run({ type: "connected", account: OLD }, { type: "failed", error: "unknown" })
    expect(pastUserReducer(failed, { type: "connected", account: OLD })).toEqual({
      step: "sign",
      account: OLD,
    })
  })
})

describe("a past user's free pick", () => {
  const verified = (tag?: string, spent?: boolean): PastUserVerified => ({
    account: OLD,
    proof: "0x01",
    publicInputs: ["0x02", "0x03", "0x04", "0x05"],
    tag,
    spent,
  })
  it.each([
    ["no check passed", undefined, "mine", false],
    ["a pick before any grant", verified("first"), "second", true],
    ["a new pick before any grant", verified("first"), undefined, true],
    // The draw's own grant held the drawn tag, so the claim never spent the proof.
    ["another tag after the drawn name was picked", verified("drawn"), "second", true],
    ["a new pick after the drawn name was picked", verified("drawn"), undefined, true],
    ["the tag its grant spent the proof on", verified("first", true), "first", true],
    // A shuffle's grant replaced the spent one in the tab: the proof stays spent.
    ["another tag after a shuffle following the grant", verified("first", true), "drawn", false],
    ["another tag after the grant", verified("first", true), "second", false],
    ["a new pick after the grant", verified("first", true), undefined, false],
    // A proof spent before the check holds no tag: no pick is free.
    ["a new pick for a proof spent before", verified(undefined, true), undefined, false],
  ] as const)("%s", (_, check, name, free) => {
    expect(pastUserPickFree(check, name)).toBe(free)
  })

  it.each([
    ["passed", { step: "confirmed" }],
    ["linked", { step: "linked" }],
    ["claimed", { step: "claimed" }],
    ["not_found", { step: "not_found" }],
    ["blocked", { step: "blocked" }],
    ["none", { step: "connect" }],
    ["unsigned", { step: "sign", error: "pastUser.unsigned" }],
    ["failed", { step: "check", error: "pastUser.unchecked" }],
  ] as const)("reports a check that ended %s", (outcome, state) => {
    expect(pastUserOutcome(state)).toBe(outcome)
  })
})
