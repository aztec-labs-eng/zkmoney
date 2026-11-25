import type { BalanceView } from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import { mainBalance } from "../../src/backupPasskey/backupReminder"

const view = (known: boolean, main: BalanceView["main"]) => ({ known, main } as BalanceView)

describe("mainBalance", () => {
  it("is unknown until the session knows Main's balance", () => {
    expect(mainBalance(view(false, { atomic: 5n }))).toBeUndefined()
  })

  it("reads a known balance with no figure above zero as zero", () => {
    expect(mainBalance(view(true, null))).toBe(0n)
    expect(mainBalance(view(true, { atomic: 5n }))).toBe(5n)
  })
})
