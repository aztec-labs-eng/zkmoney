// @vitest-environment node
/** When the verify sheet has a raised limit to tell of. */
import { expect, it } from "vitest"
import { parseUnits } from "viem"
import { selectDoneNote } from "../../src/limits/verifiedNote"

const dai = (amount: string) => parseUnits(amount, 18)

it.each([
  ["a withdrawal, under the published limit", "withdrawal", "1000", false],
  ["a withdrawal, equal to the published limit", "withdrawal", "5000", false],
  ["a withdrawal, over the published limit", "withdrawal", "20000", true],
  ["a deposit, whose verified address takes the tier's limit", "deposit", "1000", true],
] as const)("tells of a raise only where the tier makes one: %s", (_, raises, limit, told) => {
  for (const decimals of [18, undefined])
    expect(selectDoneNote(raises, dai(limit), decimals) !== undefined).toBe(told)
})
