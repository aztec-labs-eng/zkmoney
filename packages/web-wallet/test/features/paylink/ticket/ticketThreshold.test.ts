/**
 * The figures the golden-ticket threshold check compares: a link's page figure read back to its
 * exact base units, and the base-unit threshold read as dollars.
 */
import { describe, expect, it } from "vitest"
import ticketCopy from "@obsidion/wallet-features/paylink/ticketThreshold.copy"
import { fmt } from "../../../../src/lib/fmt"
import {
  linkBaseUnits,
  ticketThresholdLabel,
} from "@obsidion/wallet-features/engine/paylink/ticketThresholdUnits"

const ONE = 10n ** 18n

describe("linkBaseUnits", () => {
  it("reads the page's figure back to the note's exact base units", () => {
    expect(linkBaseUnits("25", 18)).toBe((25n * ONE).toString())
    expect(linkBaseUnits("2.999999999999999999", 18)).toBe((3n * ONE - 1n).toString())
    expect(linkBaseUnits("0.000000000000000001", 18)).toBe("1")
  })
})

describe("ticketThresholdLabel", () => {
  it("reads the base-unit threshold as dollars, and the below-threshold words carry it", () => {
    const label = ticketThresholdLabel("2500000", 6)
    expect(label).toBe("$2.5")
    expect(fmt(ticketCopy.below, { minimum: label })).toContain(label)
  })
})
