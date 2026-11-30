/** The past-user check's transition: each step moves only from the one before it. */
import { describe, expect, it } from "vitest"
import {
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
  const verified = (tag?: string): PastUserVerified => ({
    account: OLD,
    proof: "0x01",
    publicInputs: ["0x02", "0x03", "0x04", "0x05"],
    tag,
  })
  it.each([
    ["no check passed", undefined, undefined, "mine", false],
    ["a pick before any grant", verified("first"), undefined, "second", true],
    ["a grant held for a drawn tag", verified("first"), "drawn", "second", true],
    ["the tag its grant spent the proof on", verified("first"), "first", "first", true],
    ["another tag after the grant", verified("first"), "first", "second", false],
    ["a new pick after the grant", verified("first"), "first", undefined, false],
  ] as const)("%s", (_, check, grantHandle, name, free) => {
    expect(pastUserPickFree(check, grantHandle, name)).toBe(free)
  })
})
