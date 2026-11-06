/** The backup nudges' "Not now": the balance card's is saved, the one-device card's lasts a page. */
import { describe, expect, it } from "vitest"
import { createBackupNudges } from "../../src/engine/backupNudges"
import { openDatabase } from "../../src/engine/database"
import { memoryBackend } from "../../src/engine/memoryBackend"
import { loadRecords } from "../../src/engine/persistentStore"

const open = (entries: Map<string, string>) =>
  createBackupNudges({ db: openDatabase(memoryBackend(entries)).scoped("obsidion.acct.") })

describe("createBackupNudges", () => {
  it("keeps the balance card's threshold for the next session, and the one-device card's for this page", async () => {
    const entries = new Map<string, string>()
    const nudges = open(entries)
    expect(await loadRecords(nudges.putOff)).toEqual([])
    await nudges.putOffUntilAbove(2n ** 70n)
    nudges.hideForPage()
    expect(nudges.hiddenForPage.get()).toBe(true)

    const next = open(entries)
    expect(await loadRecords(next.putOff)).toEqual([{ id: "current", threshold: 2n ** 70n }])
    expect(next.hiddenForPage.get()).toBe(false)
  })
})
