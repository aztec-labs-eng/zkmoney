/** This device's rotation records as a store: read when first watched and again on each change. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  backupRotationRecords,
  getBackupRotationStore,
  resetBackupRotationStoreForTests,
} from "../../../src/features/backupPasskey/backupRotationStore"
import { createdRecord } from "../../support/backupAdd"

beforeEach(() => resetBackupRotationStoreForTests())
afterEach(() => vi.restoreAllMocks())

describe("backupRotationRecords", () => {
  it("reads the records once watched, and again after each change", async () => {
    const records = backupRotationRecords()
    expect(records.get()).toEqual({ loaded: false, value: "loading" })
    const off = records.subscribe(() => {})
    await vi.waitFor(() => expect(records.get()).toEqual({ loaded: true, value: [] }))

    await getBackupRotationStore().put(createdRecord())
    await vi.waitFor(() => expect(records.get().value).toHaveLength(1))
    off()
  })

  it("reads unreadable while storage refuses, and reads again for the next first watcher", async () => {
    const refuse = vi
      .spyOn(getBackupRotationStore(), "list")
      .mockRejectedValue(new Error("storage locked"))
    const records = backupRotationRecords()
    const off = records.subscribe(() => {})
    await vi.waitFor(() => expect(records.get()).toEqual({ loaded: true, value: "unreadable" }))
    off()

    refuse.mockRestore()
    records.subscribe(() => {})
    await vi.waitFor(() => expect(records.get().value).toEqual([]))
  })
})
