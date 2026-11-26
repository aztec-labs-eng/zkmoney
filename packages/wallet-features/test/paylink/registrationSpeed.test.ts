// @vitest-environment node
/** What a registration's speed shows, and which decision a ceremony gate keeps. */
import { describe, expect, it } from "vitest"
import type { FasterWithdrawal } from "@obsidion/front-core/headless"
import {
  afterGate,
  selectShownDecision,
  type SpeedDecision,
} from "../../src/paylink/registrationSpeed"

const noted: SpeedDecision = { tip: 0n, speed: "standard", picks: 1 }

describe("afterGate", () => {
  it("keeps the noted decision when the gate shows nothing new", () => {
    expect(afterGate(noted, undefined)).toBe(noted)
    expect(afterGate(noted, { tip: 5n, speed: "faster", picks: 1 })).toBe(noted)
  })

  it("takes the shown decision once the user picked again", () => {
    const shown: SpeedDecision = { tip: 5n, speed: "faster", picks: 2 }
    expect(afterGate(noted, shown)).toBe(shown)
    expect(afterGate(undefined, shown)).toBe(shown)
  })
})

describe("selectShownDecision", () => {
  const offer = { proverTip: 5n } as FasterWithdrawal
  const read = {
    active: true,
    schedule: { fee: 10n, min: 0n },
    loading: false,
    offer,
    noteAmount: 100n,
    proverTip: 5n,
    speed: "faster" as const,
    withdrawalFee: 1n,
    picks: 2,
  }

  it("shows the tip the choice burns once the schedule, the quote and the note read", () => {
    expect(selectShownDecision(read)).toEqual({
      tip: 5n,
      speed: "faster",
      withdrawalFee: 1n,
      picks: 2,
    })
  })

  it("decides without a note when no offer came", () => {
    expect(
      selectShownDecision({ ...read, offer: undefined, noteAmount: undefined, proverTip: 0n }),
    ).toEqual({ tip: 0n, speed: "faster", withdrawalFee: 1n, picks: 2 })
  })

  it.each<[string, Partial<typeof read>]>([
    ["while inactive", { active: false }],
    ["while the schedule is unread", { schedule: undefined }],
    ["while the first quote is out", { loading: true }],
    ["while an offer waits on the note", { noteAmount: undefined }],
  ])("shows nothing %s", (_, change) => {
    expect(selectShownDecision({ ...read, ...change })).toBeUndefined()
  })
})
