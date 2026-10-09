import { describe, expect, it } from "vitest"
import {
  pastUserReducer,
  pastUserRows,
  type PastUserEvent,
  type PastUserState,
} from "../src/features/onboarding/pastUserCheck"

const OLD = `0x3f${"00".repeat(17)}a91c` as const
const run = (...events: PastUserEvent[]) =>
  events.reduce(pastUserReducer, { step: "connect" } as PastUserState)
const view = (state: PastUserState) =>
  pastUserRows(state).map((row) => [row.label, row.status, row.detail])

describe("past-user steps", () => {
  it("walks connect, sign and check to a confirmed past user", () => {
    expect(view(run())).toEqual([
      ["Connect your old wallet", "active", undefined],
      ["Sign the message", "waiting", undefined],
      ["Checking privately in your browser", "waiting", undefined],
    ])
    expect(view(run({ type: "connected", account: OLD }, { type: "signed" }))).toEqual([
      ["Wallet connected", "done", "0x3f00…a91c"],
      ["Message signed", "done", undefined],
      ["Checking privately in your browser", "active", undefined],
    ])
    const confirmed = run(
      { type: "connected", account: OLD },
      { type: "signed" },
      { type: "confirmed" },
    )
    expect(confirmed.step).toBe("confirmed")
    expect(view(confirmed)[2]).toEqual(["Past user confirmed", "done", undefined])
  })

  it("marks the step that failed and moves no further", () => {
    const state = run(
      { type: "connected", account: OLD },
      { type: "signed" },
      { type: "failed", error: "This address was already used" },
      { type: "confirmed" },
    )
    expect(state).toMatchObject({ step: "check", error: "This address was already used" })
    expect(view(state)[2]).toEqual(["Checking privately in your browser", "failed", undefined])
  })

  it("ignores a step out of order, and starts over for a new wallet", () => {
    expect(run({ type: "confirmed" }).step).toBe("connect")
    expect(run({ type: "connected", account: OLD }, { type: "confirmed" }).step).toBe("sign")
    const failed = run({ type: "connected", account: OLD }, { type: "failed", error: "no" })
    expect(pastUserReducer(failed, { type: "connected", account: OLD })).toEqual({
      step: "sign",
      account: OLD,
    })
  })
})
