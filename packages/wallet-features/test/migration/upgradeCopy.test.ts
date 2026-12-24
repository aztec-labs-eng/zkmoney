// @vitest-environment node
/** The pay hint for a recipient still on an old version names that recipient. */
import type { MetadataMigrationRecord } from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import {
  continueLabel,
  recipientNotUpgradedCopy,
  reopenScreen,
  upgradeAllowanceWait,
  upgradePhaseLabel,
  upgradePhaseText,
  upgradeStopText,
} from "../../src/migration/upgradeCopy"
import { errorCopy } from "../../src/cutover/cutoverCopy"
import { codeCopy } from "../../src/errorCatalog"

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
    ...stop,
  } as MetadataMigrationRecord)

describe("a halted upgrade", () => {
  it.each([
    { halt: "reverted" },
    { halt: "recipient", fundsSent: true },
    { halt: "submission", fundsSent: true },
  ] as const)("asks for a report, not another try, once it cannot go on: %o", (stop) => {
    const record = stopped(stop)
    expect(reopenScreen(record)).toBe("error")
    expect(upgradeStopText(record)).toContain(errorCopy.report.idle)
  })
})

describe("an upgrade whose plan went out of date", () => {
  it("prepares again, from the screen its funds are at", () => {
    const record = stopped({ stale: true })
    expect(reopenScreen(record)).toBe("left")
    expect(continueLabel(record)).toBe(continueLabel(stopped({})))
    expect(reopenScreen(stopped({ stale: true, fundsSent: true }))).toBe("finish")
  })

  it("is checked again, not prepared, once its account update was sent", () => {
    const sent = stopped({ stale: true, bootstrapTx: "0x1" })
    expect(continueLabel(sent)).not.toBe(continueLabel(stopped({ stale: true })))
    expect(upgradeStopText(sent)).not.toBe(upgradeStopText(stopped({ stale: true })))
  })
})

describe("a waiting upgrade", () => {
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

  it("says its own allowance is used up, not the account's daily one that Settings shows", () => {
    const waitReason = ["sponsorship.allowanceExhausted" as const]
    expect(upgradePhaseText(stopped({ phase: "waiting", waitReason }))).toBe(upgradeAllowanceWait)
  })

  it("says where it stands while it waits for registration", () => {
    expect(upgradePhaseText(stopped({ phase: "waiting" }))).toBe(upgradePhaseLabel.waiting)
  })
})
