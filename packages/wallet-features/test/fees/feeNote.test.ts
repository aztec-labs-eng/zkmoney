import { describe, expect, it } from "vitest"
import { selectFeeNote, type FeeNote } from "../../src/fees/feeNote"

describe("selectFeeNote", () => {
  it.each<[string, Parameters<typeof selectFeeNote>[0], FeeNote]>([
    ["nothing before an amount", { typed: false, fee: "$1", pricing: true }, "none"],
    ["the fee once priced", { typed: true, fee: "$1", pricing: false }, { figure: "$1" }],
    [
      "the last fee faded while a new amount is priced",
      { typed: true, lastFee: "$1", pricing: true },
      { figure: "$1", stale: true },
    ],
    ["a shimmer while the first price is on its way", { typed: true, pricing: true }, "unknown"],
    [
      "why pricing failed",
      { typed: true, pricing: false, failed: "No quote" },
      { error: "No quote" },
    ],
    ["nothing when no price is on its way", { typed: true, lastFee: "$1", pricing: false }, "none"],
  ])("shows %s", (_, input, note) => {
    expect(selectFeeNote(input)).toEqual(note)
  })
})
