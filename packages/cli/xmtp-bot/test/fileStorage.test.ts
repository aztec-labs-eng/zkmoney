import { afterAll, describe, expect, it } from "vitest"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createActivity } from "@obsidion/front-core/dist/engine/activity.js"
import { FileStorageAdapter } from "../src/pipeline/fileStorage.ts"
import { kvContract } from "../../../front-core/test/engine/kvContract.ts"

const dir = mkdtempSync(join(tmpdir(), "xmtp-bot-kv-"))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

let n = 0
let path = ""
kvContract(
  "bot file store",
  () => new FileStorageAdapter((path = join(dir, `store-${n++}.json`))).kv,
  () => new FileStorageAdapter(path).kv,
)

describe("bot activity", () => {
  it("knows a stored hash after a restart, so the scan skips what it already filed", () => {
    const file = join(dir, "activity.json")
    const open = () =>
      createActivity({ kv: new FileStorageAdapter(file).kv, networkId: () => undefined })
    open().upsertScanned({
      txHash: "0xAB",
      from: "@alice",
      senderL2Address: "0xa",
      to: "@bot",
      token: { address: "0xt", name: "USD", symbol: "USD", decimals: 6, logo: "", amount: 1, price: 1 },
      amountAtomic: 1_000_000n,
      timestamp: 1,
    })
    expect(open().hasTxHash("0xab")).toBe(true)
  })
})
