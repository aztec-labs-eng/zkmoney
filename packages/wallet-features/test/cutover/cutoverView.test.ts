import { describe, expect, it } from "vitest"
import type { QueryState } from "@obsidion/front-core/headless"
import { elapsedSince, networkProven } from "../../src/cutover/cutoverView"

const held = { refreshing: false }

describe("elapsedSince", () => {
  it("is undefined before the state first held", () => {
    expect(elapsedSince(undefined, 5_000)).toBeUndefined()
  })

  it("counts from when the state began, and never below zero", () => {
    expect([elapsedSince(1_000, 61_000), elapsedSince(5_000, 4_000)]).toEqual([60_000, 0])
  })
})

describe("networkProven", () => {
  it("holds only once the read says the network proved a checkpoint", () => {
    const states: QueryState<boolean>[] = [
      { ...held, status: "pending" },
      { ...held, status: "failed", error: new Error("down") },
      { ...held, status: "ready", value: false },
      { ...held, status: "ready", value: true },
    ]
    expect(states.map(networkProven)).toEqual([false, false, false, true])
  })
})
