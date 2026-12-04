import { describe, expect, it } from "vitest"
import { TransferEventScanner } from "../../../src/core/services/transactions/TransferEventScanner"
import type { ScannedTransferEvent } from "@obsidion/sdk"
import { seededActivity } from "../../utils/transferFixture"
import { harness } from "./transferScannerHarness"

const ME = "0x" + "aa".repeat(32)
const ALICE = "0x" + "bb".repeat(32)
const CURSOR = `acct/transferScanCursor/net/${ME}`
const HASH = "0x" + "01".repeat(32)

describe("transfer scan: rows and cursor save together", () => {
  it("a failed save keeps neither the receive nor the cursor, and the next pass files both", async () => {
    const transfers = seededActivity()
    const { db, backend } = transfers
    await transfers.ready
    const event: ScannedTransferEvent = {
      txHash: HASH,
      from: ALICE,
      to: ME,
      amount: "5",
      blockNumber: 10,
    }
    const scanner = new TransferEventScanner({
      now: () => Date.now(),
      source: {
        headBlock: async () => 100,
        listIncoming: async () => [event],
        blockTimestampMs: async (b) => b * 1000,
      },
      db,
      transactionStore: transfers,
      tags: { resolveL2: async () => null },
      contacts: { findByL2Address: async () => null },
      token: { address: "0xtok", symbol: "DAI", decimals: 6 },
    })
    const ctx = { accountAddress: ME, accountTag: "me", networkId: "net" }

    backend.failing.commits = true
    await expect(scanner.pass(ctx, { full: true })).rejects.toMatchObject({ code: "unknown" })
    expect(await transfers.hasTxHash(HASH)).toBe(false)
    expect(backend.entries.get(CURSOR)).toBeUndefined()
    expect([...backend.entries.keys()].filter((k) => k.startsWith("acct/transfers/"))).toEqual([])

    backend.failing.commits = false
    await scanner.pass(ctx, { full: true })
    expect(await transfers.hasTxHash(HASH)).toBe(true)
    expect(backend.entries.get(CURSOR)).toBe("100")
    expect(backend.entries.get(`acct/transfers/${HASH}`)).toBeDefined()
  })

  it("ignores an older build's cursor, so the pass files what lies below it, as a fresh device's does", async () => {
    const below = { txHash: HASH, from: ALICE, to: ME, amount: "5", blockNumber: 10 }
    const h = harness({
      head: 1_100,
      list: (from, to) => [below].filter((e) => e.blockNumber >= from && e.blockNumber < to),
    })
    h.backend.entries.set(`@obsidion/transfer-scan/cursor/v1/net/${ME}`, "1000")
    await h.pass()
    expect(await h.transfers.hasTxHash(HASH)).toBe(true)
    expect(h.backend.entries.get(CURSOR)).toBe("1100")
  })
})
