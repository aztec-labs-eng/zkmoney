import { afterAll, describe, expect, it } from "vitest"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createTransfers } from "@obsidion/front-core/dist/engine/transfers.js"
import { createXmtpCursors } from "@obsidion/front-core/dist/engine/xmtpCursors.js"
import { LEGACY_XMTP_CURSORS_KEY } from "@obsidion/front-core/dist/storageMigrations/xmtpCursors.js"
import { scannedRow } from "@obsidion/front-core/dist/core/services/transactions/TransferEventScanner.js"
import { FileStorageAdapter } from "../src/pipeline/fileStorage.ts"
import { backendContract } from "../../../front-core/test/engine/backendContract.ts"

const dir = mkdtempSync(join(tmpdir(), "xmtp-bot-kv-"))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

let n = 0
let path = ""
const failing = (on: boolean) => (on ? mkdirSync(`${path}.tmp`) : rmSync(`${path}.tmp`, { recursive: true }))
backendContract("bot file backend", () => new FileStorageAdapter((path = join(dir, `db-${n++}.json`))).backend, {
  reopen: () => new FileStorageAdapter(path).backend,
  failing,
})

describe("bot activity", () => {
  it("knows a stored hash after a restart, so the scan skips what it already filed", async () => {
    const file = join(dir, "activity.json")
    const open = () => createTransfers({ db: new FileStorageAdapter(file).db, now: () => Date.now() })
    await open().record(
      scannedRow({
        txHash: "0xAB",
        from: "@alice",
        senderL2Address: "0xa",
        to: "@bot",
        token: { address: "0xt", name: "USD", symbol: "USD", decimals: 6, logo: "", amount: 1, price: 1 },
        amountAtomic: 1_000_000n,
        timestamp: 1,
        networkId: "0xnet",
      }),
    )
    expect(await open().hasTxHash("0xab")).toBe(true)
  })
})

describe("bot inbox cursors", () => {
  it("carries an older build's cursors once, and keeps the saved ones across a restart", async () => {
    const file = join(dir, "cursors.json")
    const map = { installationId: "install-A", cursors: { convA: 100 } }
    writeFileSync(file, JSON.stringify({ [LEGACY_XMTP_CURSORS_KEY]: JSON.stringify(map) }))
    const open = () => createXmtpCursors({ db: new FileStorageAdapter(file).db })
    expect((await open().load()).cursors).toEqual({ convA: 100n })
    await open().save({ installationId: "install-A", cursors: { convA: 200n } })
    expect(await open().load()).toMatchObject({
      installationId: "install-A",
      cursors: { convA: 200n },
    })
  })
})

describe("bot file store", () => {
  it("keeps nothing in memory that the file did not save", async () => {
    const blocker = join(dir, "not-a-dir")
    writeFileSync(blocker, "")
    const { backend } = new FileStorageAdapter(join(blocker, "store.json"))
    await expect(backend.apply([["cursor", "9"]])).rejects.toThrow()
    expect(await backend.get("cursor")).toBeUndefined()
  })
})
