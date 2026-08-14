import { beforeEach, describe, expect, it } from "vitest"
import type { Address } from "viem"
import { InMemoryStorageAdapter } from "../../__test-helpers__/InMemoryStorageAdapter"
import { resetSingleton } from "../../__test-helpers__/resetSingleton"
import {
  SIPADepositStore,
  type SIPADepositPhase,
  type SIPADepositRecord,
} from "../../../src/core/services/deposits/SIPADepositStore"

const SIPA_ADDR = "0xAbCdEf0123456789abcdef0123456789abcdef01" as Address
const RECIPIENT = "0x2589c51355cabd0722def6dabd818a309c4a8fc2d4cbc3ce2bf2eaaf59318456"

function makeFallback(): Omit<SIPADepositRecord, "sipaAddress" | "phase"> {
  return {
    recipientL2Address: RECIPIENT,
    messageSecret: "0x" + "11".repeat(32),
    recipientHash: "0x" + "22".repeat(32),
    recoveryAddress: "0xfd9df8ea9d7350063da52e60e7e1b6d78449786a",
    l1ChainId: 11155111,
    amount: "12.5",
    tokenSymbol: "BOLD",
    startTime: 1000,
  }
}

function freshStore(): SIPADepositStore {
  resetSingleton(SIPADepositStore as unknown as { instance: SIPADepositStore | null })
  return SIPADepositStore.get(new InMemoryStorageAdapter())
}

describe("SIPADepositStore", () => {
  let store: SIPADepositStore

  beforeEach(() => {
    store = freshStore()
  })

  it("creates via fallback, keys lowercased, and reads back", async () => {
    await store.upsert(SIPA_ADDR, { phase: "broadcast" }, makeFallback())
    const record = store.get(SIPA_ADDR.toLowerCase() as Address)
    expect(record?.sipaAddress).toBe(SIPA_ADDR)
    expect(record?.phase).toBe("broadcast")
    expect(store.list()).toHaveLength(1)
  })

  it("throws when patching a missing record without a fallback", async () => {
    await expect(store.upsert(SIPA_ADDR, { phase: "sweeping" })).rejects.toThrow(/no existing/)
  })

  it("shallow-merges patches onto the existing record", async () => {
    await store.upsert(SIPA_ADDR, { phase: "broadcast" }, makeFallback())
    await store.upsert(SIPA_ADDR, {
      phase: "pendingClaim",
      inboxIndex: "42",
      netAmount: "12400000",
    })
    const record = store.get(SIPA_ADDR)
    expect(record?.phase).toBe("pendingClaim")
    expect(record?.inboxIndex).toBe("42")
    expect(record?.messageSecret).toBe(makeFallback().messageSecret)
  })

  it("round-trips the raw-units fee field", async () => {
    await store.upsert(SIPA_ADDR, { phase: "funded", fee: "250000000000000000" }, makeFallback())
    expect(store.get(SIPA_ADDR)?.fee).toBe("250000000000000000")
  })

  it("leaves fee undefined when unstamped", async () => {
    await store.upsert(SIPA_ADDR, { phase: "broadcast" }, makeFallback())
    expect(store.get(SIPA_ADDR)?.fee).toBeUndefined()
  })

  it("stamps endTime exactly on the terminal phases {claimed, failed, recovered}", async () => {
    const terminal: SIPADepositPhase[] = ["claimed", "failed", "recovered"]
    const nonTerminal: SIPADepositPhase[] = [
      "resolved",
      "funded",
      "broadcast",
      "sweeping",
      "pendingClaim",
      "recoverable",
    ]
    for (const [i, phase] of nonTerminal.entries()) {
      const addr = `0x${String(i).padStart(2, "0")}${"00".repeat(19)}` as Address
      await store.upsert(addr, { phase }, makeFallback())
      expect(store.get(addr)?.endTime).toBeUndefined()
    }
    for (const [i, phase] of terminal.entries()) {
      const addr = `0xff${String(i).padStart(2, "0")}${"00".repeat(18)}` as Address
      await store.upsert(addr, { phase }, makeFallback())
      expect(store.get(addr)?.endTime).toBeGreaterThan(0)
    }
  })

  it("notifies list listeners on upsert", async () => {
    const snapshots: SIPADepositRecord[][] = []
    store.onListChanged((records) => snapshots.push(records))
    await store.upsert(SIPA_ADDR, { phase: "broadcast" }, makeFallback())
    expect(snapshots.at(-1)).toHaveLength(1)
    expect(snapshots.at(-1)?.[0]?.phase).toBe("broadcast")
  })

  describe("demote (reorg)", () => {
    it("claimed (L2-derived) demotes to pendingClaim: endTime cleared, epoch bumped, claim anchor kept", async () => {
      await store.upsert(
        SIPA_ADDR,
        { phase: "claimed", claimTxHash: "0x" + "aa".repeat(32) },
        makeFallback(),
      )

      const demoted = await store.demote(SIPA_ADDR, "pendingClaim")

      expect(demoted?.phase).toBe("pendingClaim")
      expect(demoted?.endTime).toBeUndefined()
      expect(demoted?.reorgEpoch).toBe(1)
      expect(demoted?.claimTxHash).toBe("0x" + "aa".repeat(32))
    })

    it("L1-derived terminals (recovered, failed) refuse demote", async () => {
      await store.upsert(SIPA_ADDR, { phase: "recovered" }, makeFallback())
      const unchanged = await store.demote(SIPA_ADDR, "recoverable")
      expect(unchanged?.phase).toBe("recovered")
      expect(unchanged?.reorgEpoch).toBeUndefined()

      const addr2 = ("0x" + "bb".repeat(20)) as Address
      await store.upsert(addr2, { phase: "failed" }, makeFallback())
      expect((await store.demote(addr2, "pendingClaim"))?.phase).toBe("failed")
    })

    it("L1-derived non-terminal phases refuse demote", async () => {
      await store.upsert(SIPA_ADDR, { phase: "pendingClaim" }, makeFallback())
      expect((await store.demote(SIPA_ADDR, "sweeping"))?.phase).toBe("pendingClaim")
    })

    it("returns null for an unknown record", async () => {
      expect(await store.demote(SIPA_ADDR, "pendingClaim")).toBeNull()
    })

    it("drops the demoted inbox index from the dedup set so a rescan re-claims", async () => {
      await store.upsert(
        SIPA_ADDR,
        { phase: "claimed", inboxIndex: "7", claimedInboxIndexes: ["3", "7"] },
        makeFallback(),
      )

      const demoted = await store.demote(SIPA_ADDR, "pendingClaim")
      expect(demoted?.claimedInboxIndexes).toEqual(["3"])

      // Scan seam: dedup no longer skips index 7, and the re-claim upsert
      // carries the record's fresh epoch (what markClaimed now threads).
      await store.upsert(SIPA_ADDR, {
        phase: "claimed",
        inboxIndex: "7",
        claimedInboxIndexes: ["3", "7"],
        reorgEpoch: demoted?.reorgEpoch,
      })
      const reclaimed = store.get(SIPA_ADDR)
      expect(reclaimed?.phase).toBe("claimed")
      expect(reclaimed?.claimedInboxIndexes).toEqual(["3", "7"])
    })

    it("stale forward upsert (no epoch) after demote is a no-op; matching epoch re-advances", async () => {
      await store.upsert(SIPA_ADDR, { phase: "claimed" }, makeFallback())
      await store.demote(SIPA_ADDR, "pendingClaim") // epoch 1

      await store.upsert(SIPA_ADDR, { phase: "claimed" })
      expect(store.get(SIPA_ADDR)?.phase).toBe("pendingClaim")

      await store.upsert(SIPA_ADDR, { phase: "claimed", reorgEpoch: 1 })
      expect(store.get(SIPA_ADDR)?.phase).toBe("claimed")
      expect(store.get(SIPA_ADDR)?.endTime).toBeGreaterThan(0)
    })
  })
})

describe("SIPADepositStore.upsertDeposit (per-deposit entries)", () => {
  let store: SIPADepositStore

  beforeEach(async () => {
    store = freshStore()
    await store.upsert(SIPA_ADDR, { phase: "broadcast" }, makeFallback())
  })

  it("binds the base entry while it is unbound, then owns re-writes of the same index", async () => {
    await store.upsertDeposit(SIPA_ADDR, "7", { phase: "pendingClaim", amount: "0.99" })
    expect(store.list()).toHaveLength(1)
    expect(store.get(SIPA_ADDR)).toMatchObject({ phase: "pendingClaim", inboxIndex: "7" })

    await store.upsertDeposit(SIPA_ADDR, "7", { phase: "claimed", amount: "0.99" })
    expect(store.list()).toHaveLength(1)
    expect(store.get(SIPA_ADDR)?.phase).toBe("claimed")
  })

  it("a different index creates a sibling entry seeded from the base, minus per-deposit/scan fields", async () => {
    await store.upsert(SIPA_ADDR, {
      phase: "claimed",
      inboxIndex: "7",
      netAmount: "990000",
      sweepTxHash: ("0x" + "ab".repeat(32)) as SIPADepositRecord["sweepTxHash"],
      claimedInboxIndexes: ["7"],
      lastScannedBlock: "123",
      walletName: "Rainbow",
      fundingFromAddress: "0x39dd57b9f2b16e5c9e9e35e18b73c8a2a5d1f7c4" as Address,
    })
    const sibling = await store.upsertDeposit(SIPA_ADDR, "9", {
      phase: "claimed",
      amount: "0.5",
      netAmount: "500000",
    })

    expect(store.list()).toHaveLength(2)
    expect(sibling).toMatchObject({
      entryId: `${SIPA_ADDR.toLowerCase()}#9`,
      inboxIndex: "9",
      netAmount: "500000",
      // Identity/attribution inherited; per-deposit + scan fields not.
      walletName: "Rainbow",
      fundingFromAddress: "0x39dd57b9f2b16e5c9e9e35e18b73c8a2a5d1f7c4",
    })
    expect(sibling.sweepTxHash).toBeUndefined()
    expect(sibling.lastScannedBlock).toBeUndefined()
    expect(sibling.claimedInboxIndexes).toBeUndefined()
    expect(sibling.endTime).toBeDefined() // terminal stamping applies to siblings
    // Base untouched apart from what the caller writes there.
    expect(store.get(SIPA_ADDR)).toMatchObject({ inboxIndex: "7", netAmount: "990000" })
  })

  it("demoting a sibling drops its index from the BASE dedup set", async () => {
    await store.upsert(SIPA_ADDR, { phase: "claimed", inboxIndex: "7", claimedInboxIndexes: ["7"] })
    await store.upsertDeposit(SIPA_ADDR, "9", {
      phase: "claimed",
      amount: "0.5",
      claimTxHash: "0xclaim9",
    })
    await store.upsert(SIPA_ADDR, {
      phase: "claimed",
      claimedInboxIndexes: ["7", "9"],
    })

    const siblingKey = `${SIPA_ADDR.toLowerCase()}#9`
    const demoted = await store.demote(siblingKey, "pendingClaim")

    expect(demoted).toMatchObject({ phase: "pendingClaim", inboxIndex: "9" })
    expect(demoted?.reorgEpoch).toBe(1)
    expect(store.get(SIPA_ADDR)?.claimedInboxIndexes).toEqual(["7"])
  })

  it("throws when no base record exists", async () => {
    const other = "0x1111111111111111111111111111111111111111" as Address
    await expect(store.upsertDeposit(other, "1", { phase: "claimed", amount: "1" })).rejects.toThrow(
      /no base record/,
    )
  })
})
