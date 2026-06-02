import { describe, it, expect, vi } from "vitest"

// The facade calls requireNativeModule("ICloudBackup") at import time. There is
// no native iOS module under vitest, so mock `expo` to make it absent — this
// exercises the graceful-degradation path (the real behavior on non-iOS / test).
vi.mock("expo", () => ({
  requireNativeModule: () => {
    throw new Error("native module unavailable in test")
  },
}))

import {
  ICloudBackup,
  ICloudBackupError,
  mapICloudError,
  parseDownloadingStatus,
} from "../../../modules/icloud-backup/index"

describe("mapICloudError", () => {
  it("maps native reject codes to stable kinds", () => {
    expect(mapICloudError({ code: "NOT_AVAILABLE" }).kind).toBe("unavailable")
    expect(mapICloudError({ code: "NOT_SIGNED_IN" }).kind).toBe("unavailable")
    expect(mapICloudError({ code: "NOT_DOWNLOADED" }).kind).toBe("not-downloaded")
    expect(mapICloudError({ code: "QUOTA_FULL" }).kind).toBe("quota-full")
    expect(mapICloudError({ code: "NOT_FOUND" }).kind).toBe("not-found")
  })

  it("maps unknown or codeless errors to io", () => {
    expect(mapICloudError({ code: "SOMETHING_ELSE" }).kind).toBe("io")
    expect(mapICloudError(new Error("boom")).kind).toBe("io")
    expect(mapICloudError("nope").kind).toBe("io")
  })

  it("passes an existing ICloudBackupError through unchanged", () => {
    const e = new ICloudBackupError("quota-full", "full")
    expect(mapICloudError(e)).toBe(e)
  })
})

describe("parseDownloadingStatus", () => {
  it("treats only 'current' as downloaded", () => {
    expect(parseDownloadingStatus("current")).toBe("current")
    expect(parseDownloadingStatus("not-downloaded")).toBe("not-downloaded")
    expect(parseDownloadingStatus("downloading")).toBe("not-downloaded")
  })
})

describe("ICloudBackup facade with no native module", () => {
  it("reports iCloud unavailable rather than throwing", async () => {
    await expect(ICloudBackup.isICloudAvailable()).resolves.toBe(false)
  })

  it("throws a typed 'unavailable' error for operations that need the container", async () => {
    await expect(ICloudBackup.writePair("n", "AA==", "AA==")).rejects.toMatchObject({
      kind: "unavailable",
    })
    await expect(ICloudBackup.read("n", "archive")).rejects.toMatchObject({ kind: "unavailable" })
    await expect(ICloudBackup.getDownloadingStatus("n")).rejects.toMatchObject({
      kind: "unavailable",
    })
    await expect(ICloudBackup.delete("n")).rejects.toMatchObject({ kind: "unavailable" })
  })
})
