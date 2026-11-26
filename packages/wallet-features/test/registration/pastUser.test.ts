/** The past-user check's transition: each step moves only from the one before it. */
import { describe, expect, it } from "vitest"
import {
  pastUserReducer,
  type PastUserEvent,
  type PastUserState,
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
