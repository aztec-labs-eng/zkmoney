import { afterAll, describe, expect, it } from "vitest"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createActivity } from "@obsidion/front-core/dist/engine/activity.js"
import { scannedRow } from "@obsidion/front-core/dist/core/services/transactions/TransferEventScanner.js"
import * as stores from "@obsidion/front-core/dist/engine/store.js"
import { FileStorageAdapter } from "../src/pipeline/fileStorage.ts"
import { kvContract } from "../../../front-core/test/engine/kvContract.ts"
import { backendContract } from "../../../front-core/test/engine/backendContract.ts"

const dir = mkdtempSync(join(tmpdir(), "xmtp-bot-kv-"))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

let n = 0
let path = ""
kvContract("bot file store", () => new FileStorageAdapter((path = join(dir, `store-${n++}.json`))).kv, {
  reopen: () => new FileStorageAdapter(path).kv,
  // A directory where the temp file goes makes every write fail.
  failing: (on) => (on ? mkdirSync(`${path}.tmp`) : rmSync(`${path}.tmp`, { recursive: true })),
  stores,
})

const failing = (on: boolean) => (on ? mkdirSync(`${path}.tmp`) : rmSync(`${path}.tmp`, { recursive: true }))
backendContract("bot file backend", () => new FileStorageAdapter((path = join(dir, `db-${n++}.json`))).backend, {
  reopen: () => new FileStorageAdapter(path).backend,
  failing,
})

describe("bot activity", () => {
  it("knows a stored hash after a restart, so the scan skips what it already filed", async () => {
    const file = join(dir, "activity.json")
    const open = () =>
      createActivity({ db: new FileStorageAdapter(file).db, networkId: () => undefined })
    await open().record(
      scannedRow({
        txHash: "0xAB",
        from: "@alice",
        senderL2Address: "0xa",
        to: "@bot",
        token: { address: "0xt", name: "USD", symbol: "USD", decimals: 6, logo: "", amount: 1, price: 1 },
        amountAtomic: 1_000_000n,
        timestamp: 1,
      }),
    )
    expect(await open().hasTxHash("0xab")).toBe(true)
  })
})

describe("bot file store", () => {
  it("keeps nothing in memory that the file did not save", async () => {
    const blocker = join(dir, "not-a-dir")
    writeFileSync(blocker, "")
    const kv = new FileStorageAdapter(join(blocker, "store.json")).kv
    await expect(kv.commitTransaction([["cursor", "9"]])).rejects.toThrow()
    expect(kv.getItem("cursor")).toBeNull()
  })
})
