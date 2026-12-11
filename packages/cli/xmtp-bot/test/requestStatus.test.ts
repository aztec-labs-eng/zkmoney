import { afterAll, describe, expect, it, vi } from "vitest"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createTransfers } from "@obsidion/front-core/headless"
import { FileStorageAdapter } from "../src/pipeline/fileStorage.ts"
import { botRequests, watchRequestStatus } from "../src/pipeline/mount.ts"

const dir = mkdtempSync(join(tmpdir(), "xmtp-bot-status-"))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe("request status", () => {
  it("reports a decline only once it is saved, and the retry that lands reports it once", async () => {
    const path = join(dir, "store.json")
    const { db } = new FileStorageAdapter(path)
    const bot = botRequests(db, createTransfers({ db, now: () => Date.now() }))
    const { requests } = bot
    await requests.add({
      id: "r1",
      contactTag: "alice",
      amountAtomic: "1000000",
      tokenDecimals: 6,
      asset: "USD",
      direction: "incoming",
      status: "pending",
      createdAt: 1,
      kind: "contact",
    })
    const onStatus = vi.fn()
    watchRequestStatus(bot, onStatus)
    await vi.waitFor(() => expect(bot.paying.get().loaded).toBe(true))
    // A directory where the temp file goes makes the write fail.
    mkdirSync(`${path}.tmp`)
    await expect(requests.decline("r1")).rejects.toThrow()
    expect(onStatus).not.toHaveBeenCalled()
    rmSync(`${path}.tmp`, { recursive: true })
    await requests.decline("r1")
    expect(onStatus.mock.calls).toEqual([["r1", "declined", undefined]])
  })
})
