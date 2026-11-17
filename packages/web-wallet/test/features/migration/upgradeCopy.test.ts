// @vitest-environment node
/** The pay hint for a recipient still on an old version names that recipient. */
import type { MetadataMigrationRecord } from "@obsidion/front-core"
import { describe, expect, it } from "vitest"
import {
  continueLabel,
  recipientNotUpgradedCopy,
  reopenScreen,
  upgradeStopText,
} from "../../../src/features/migration/upgradeCopy"
import { errorCopy } from "../../../src/features/cutover/cutoverCopy"

describe("recipientNotUpgradedCopy.payHint", () => {
  it("names the recipient by tag", () => {
    expect(recipientNotUpgradedCopy.payHint("mina")).toContain("@mina")
    expect(recipientNotUpgradedCopy.payHint("mina")).not.toBe(
      recipientNotUpgradedCopy.requestHint("mina"),
    )
  })
})

const stopped = (stop: Partial<MetadataMigrationRecord>) =>
  ({
    id: "run",
    binding: "b",
    phase: "needsAttention",
    allowance: "unknown",
    ...stop,
  } as MetadataMigrationRecord)

describe("a halted upgrade", () => {
  it.each([
    { halt: "reverted" },
    { halt: "recipient", fundsSent: true },
    { halt: "account", fundsSent: true },
  ] as const)("asks for a report, not another try, once it cannot go on: %o", (stop) => {
    const record = stopped(stop)
    expect(reopenScreen(record)).toBe("error")
    expect(upgradeStopText(record)).toContain(errorCopy.report.idle)
    expect(upgradeStopText(record)).not.toMatch(/try again/i)
  })

  it("prepares again when an earlier version halted it for changed deployments", () => {
    const record = stopped({ halt: "account" })
    expect(reopenScreen(record)).toBe("left")
    expect(upgradeStopText(record)).toBe(upgradeStopText(stopped({ stale: true })))
    expect(continueLabel(record)).toBe(continueLabel(stopped({})))
  })
})
