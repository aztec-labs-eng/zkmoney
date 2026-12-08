// @vitest-environment node
/** The pay hint for a recipient still on an old version names that recipient. */
import { hardHalt, type MetadataMigrationRecord } from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import {
  continueLabel,
  recipientNotUpgradedCopy,
  reopenScreen,
  upgradePhaseLabel,
  upgradePhaseText,
  upgradeStopText,
} from "../../src/migration/upgradeCopy"
import { errorCopy } from "../../src/cutover/cutoverCopy"
import { codeCopy } from "../../src/errorCatalog"
import catalogCopy from "../../src/errorCatalog.copy"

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
    const text = upgradeStopText(record, hardHalt(record))
    expect(reopenScreen(record, hardHalt(record))).toBe("error")
    expect(text).toContain(errorCopy.report.idle)
  })

  it("prepares again when an earlier version halted it for changed deployments", () => {
    const record = stopped({ halt: "account" })
    expect(reopenScreen(record, hardHalt(record))).toBe("left")
    expect(upgradeStopText(record, hardHalt(record))).toBe(
      upgradeStopText(stopped({ stale: true }), false),
    )
    expect(continueLabel(record)).toBe(continueLabel(stopped({})))
  })
})

describe("a waiting upgrade", () => {
  it("says why it waits, in the subsidy's words", () => {
    const record = stopped({
      phase: "waiting",
      waitReason: ["migration.priceStale", "migration.subsidyLow"],
    })
    expect(upgradePhaseText(record)).toBe(
      [catalogCopy["migration.priceStale"], catalogCopy["migration.subsidyLow"]].join(" "),
    )
  })

  it("reads each code as codeCopy gives it, pieces included, and skips a code with no words", () => {
    const text = upgradePhaseText(
      stopped({
        phase: "waiting",
        waitReason: ["migration.priceStale", "passkey.phoneUnreachable", "passkey.setUnread"],
      }),
    )
    expect(text).toBe(
      [
        codeCopy({ code: "migration.priceStale" }),
        codeCopy({ code: "passkey.phoneUnreachable" }),
      ].join(" "),
    )
  })

  it("says where it stands while it waits for registration", () => {
    expect(upgradePhaseText(stopped({ phase: "waiting" }))).toBe(upgradePhaseLabel.waiting)
  })
})
