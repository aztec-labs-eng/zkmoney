/** Whether Savings shows, from the first balance and the account's lines. */
import type { SavingsLineFigures } from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import { selectSavingsShown } from "../../src/savings/savingsShown"

const FIGURES = { position: null } as unknown as SavingsLineFigures

describe("selectSavingsShown", () => {
  it.each([
    ["shows Savings after the first balance to an account with a line", true, [FIGURES], true],
    ["hides Savings after the first balance from an account with no line", true, [], false],
    ["hides Savings before the first balance, even with a line", false, [FIGURES], false],
  ])("%s", (_, shown, lines, expected) => {
    expect(selectSavingsShown({ lines }, shown)).toBe(expected)
  })
})
