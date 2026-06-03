import { describe, it, expect } from "vitest"

import {
  describeBackupOutcome,
  describeICloudError,
  describeRestoreOutcome,
  describeRestorePreview,
} from "../../../src/backend/xmtp/backupRestoreMessages"

describe("describeBackupOutcome", () => {
  it("distinguishes complete vs partial success", () => {
    expect(describeBackupOutcome({ status: "ok", name: "n", exportedAtNs: 1, complete: true }).title).toBe(
      "Backed up",
    )
    const partial = describeBackupOutcome({ status: "ok", name: "n", exportedAtNs: 1, complete: false })
    expect(partial.body.toLowerCase()).toContain("still syncing")
  })

  it("covers every backup status", () => {
    for (const status of [
      "not-ready",
      "in-progress",
      "refused-older",
      "refused-less-complete",
      "refused-unverifiable",
    ] as const) {
      const msg = describeBackupOutcome({ status })
      expect(msg.title).toBeTruthy()
      expect(msg.body).toBeTruthy()
    }
  })
})

describe("describeRestoreOutcome", () => {
  it("gives distinct copy for wrong-network vs no-backup", () => {
    expect(describeRestoreOutcome({ status: "wrong-network" }).title).not.toBe(
      describeRestoreOutcome({ status: "no-backup" }).title,
    )
  })

  it("covers every restore status (cancelled has an empty body)", () => {
    const statuses = [
      "restored",
      "not-ready",
      "no-backup",
      "wrong-network",
      "not-downloaded",
      "corrupt",
      "cancelled",
    ] as const
    for (const status of statuses) {
      const msg = describeRestoreOutcome(
        status === "restored" ? { status, exportedAtNs: 1, elements: ["messages"] } : { status },
      )
      expect(msg.title).toBeTruthy()
      if (status !== "cancelled") expect(msg.body).toBeTruthy()
    }
  })
})

describe("describeICloudError", () => {
  it("maps known kinds and falls back for unknown", () => {
    expect(describeICloudError({ kind: "unavailable" }).title).toBe("iCloud unavailable")
    expect(describeICloudError({ kind: "quota-full" }).body.toLowerCase()).toContain("free up")
    expect(describeICloudError({ kind: "not-found" }).title).toBe("No backup found")
    expect(describeICloudError(new Error("boom")).title).toBe("iCloud error")
    expect(describeICloudError(null).title).toBe("iCloud error")
  })

  it("surfaces the underlying message for io / unknown errors (diagnosable alert)", () => {
    const io = Object.assign(new Error("permission denied"), { kind: "io" })
    expect(describeICloudError(io).body).toContain("permission denied")
    // ...but never leaks a literal "undefined" when there's no message.
    expect(describeICloudError(null).body).not.toContain("undefined")
  })
})

describe("describeRestorePreview", () => {
  it("names the content and flags partial backups", () => {
    const full = describeRestorePreview({ exportedAtNs: 1_700_000_000_000_000_000, elements: ["messages", "consent"], complete: true })
    expect(full).toContain("messages and contacts")
    expect(full).toContain("Restore your")
    expect(full).not.toContain("partial")

    const partial = describeRestorePreview({ exportedAtNs: 1_700_000_000_000_000_000, elements: ["messages"], complete: false })
    expect(partial.toLowerCase()).toContain("partial")
  })
})
