import { describe, expect, it, vi } from "vitest"
import { TransferEventScanner } from "../../../src/core/services/transactions/TransferEventScanner"
import { createMemoryKv, type KvStore } from "../../../src/engine/kv"
import type { ScannedTransferEvent } from "@obsidion/sdk"
import { seededActivity } from "../../utils/activityFixture"
import { makeScheduler } from "../../utils/xmtpReceiveFixtures"

const ME = "0x" + "aa".repeat(32)
const ALICE = "0x" + "bb".repeat(32)
const CURSOR = `@obsidion/transfer-scan/cursor/v1/net/${ME}`
const HASH = "0x" + "01".repeat(32)

/** A memory store whose transactions fail while `down` is set. */
function flakyKv(): { kv: KvStore; down: { value: boolean } } {
  const inner = createMemoryKv()
  const down = { value: false }
  return {
    down,
    kv: {
      ...inner,
      commitTransaction: (ops) =>
        down.value ? Promise.reject(new Error("disk")) : inner.commitTransaction(ops),
    },
  }
}

describe("transfer scan: rows and cursor save together", () => {
  it("a failed save keeps neither the receive nor the cursor, and the next pass files both", async () => {
    const { kv, down } = flakyKv()
    const onIncoming = vi.fn()
    const activity = seededActivity([], { kv, onIncoming })
    const event: ScannedTransferEvent = {
      txHash: HASH,
      from: ALICE,
      to: ME,
      amount: "5",
      blockNumber: 10,
    }
    const scanner = new TransferEventScanner({
      source: {
        headBlock: async () => 100,
        listIncoming: async () => [event],
        blockTimestampMs: async (b) => b * 1000,
      },
      kv,
      transactionStore: activity,
      tags: { resolveL2: async () => null },
      contacts: { findByL2Address: async () => null },
      token: { address: "0xtok", symbol: "DAI", decimals: 6 },
      scheduler: makeScheduler(),
    })
    const ctx = { accountAddress: ME, accountTag: "me", networkId: "net" }

    down.value = true
    await scanner.start(ctx)
    expect(activity.hasTxHash(HASH)).toBe(false)
    expect(kv.getItem(CURSOR)).toBeNull()
    expect(kv.keys().filter((k) => k.startsWith("acct/activity/"))).toEqual([])
    expect(onIncoming).not.toHaveBeenCalled()

    down.value = false
    await scanner.tickNow()
    expect(activity.hasTxHash(HASH)).toBe(true)
    expect(kv.getItem(CURSOR)).toBe("100")
    expect(kv.getItem(`acct/activity/${HASH}`)).not.toBeNull()
    expect(onIncoming).toHaveBeenCalledTimes(1)
    scanner.stop()
  })

  it("refuses a cursor kept apart from the rows", async () => {
    const activity = seededActivity([])
    const apart = createMemoryKv()
    const scanner = new TransferEventScanner({
      source: {
        headBlock: async () => 100,
        listIncoming: async () => [],
        blockTimestampMs: async () => 0,
      },
      kv: apart,
      transactionStore: activity,
      tags: { resolveL2: async () => null },
      contacts: { findByL2Address: async () => null },
      token: { address: "0xtok", symbol: "DAI", decimals: 6 },
      scheduler: makeScheduler(),
    })
    await scanner.start({ accountAddress: ME, accountTag: "me", networkId: "net" })
    expect(apart.getItem(CURSOR)).toBeNull()
    scanner.stop()
  })
})
