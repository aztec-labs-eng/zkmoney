import { describe, expect, it, vi } from "vitest"
import type { Address } from "viem"
import type { IStorageAdapter } from "../../src/core/storages/adapter"
import {
  PXE_STORE_WIPE_KEY,
  markPxeStoreWiped,
  reconcilePxeStoreWipe,
} from "../../src/core/services/pxeStoreWipe"
import { SIPADepositStore } from "../../src/core/services/deposits/SIPADepositStore"
import { resetSingleton } from "../__test-helpers__/resetSingleton"

/** The web adapter's shape: the wipe record is device-wide, every other key lives under the signed-in account. */
function deviceStorage() {
  const m = new Map<string, string>()
  let account = "A"
  const failing = new Set<string>()
  const scoped = (k: string) => (k === PXE_STORE_WIPE_KEY ? k : `${account}.${k}`)
  const storage: IStorageAdapter = {
    getItem: async (k) => m.get(scoped(k)) ?? null,
    setItem: async (k, v) => {
      if (failing.has(k)) throw new Error(`write to ${k} failed`)
      m.set(scoped(k), v)
    },
    removeItem: async (k) => void m.delete(scoped(k)),
    clear: async () => m.clear(),
  }
  return { storage, m, signIn: (id: string) => void (account = id), failing }
}

function account(storage: IStorageAdapter, recipient: string) {
  const sipaDeposits = { resetClaimTracking: vi.fn(async () => 1) }
  const reconcile = (networkId = "net") =>
    reconcilePxeStoreWipe({ storage, networkId, recipientL2Address: recipient, sipaDeposits })
  return { reconcile, resets: sipaDeposits.resetClaimTracking }
}

describe("pxeStoreWipe", () => {
  it("does nothing while no wipe is recorded", async () => {
    const d = deviceStorage()
    const a = account(d.storage, "0xA")

    expect(await a.reconcile()).toBe(false)
    expect(a.resets).not.toHaveBeenCalled()
  })

  it("resets every account once per wipe, each in its own namespace, and again after the next wipe", async () => {
    const d = deviceStorage()
    const a = account(d.storage, "0xA")
    await markPxeStoreWiped(d.storage, "net")

    expect(await a.reconcile()).toBe(true)
    expect(a.resets).toHaveBeenCalledWith({ recipientL2Address: "0xA", networkId: "net" })
    expect(await a.reconcile()).toBe(false)
    expect(await a.reconcile("elsewhere")).toBe(false)
    expect(a.resets).toHaveBeenCalledTimes(1)

    d.signIn("B")
    const b = account(d.storage, "0xB")
    expect(await b.reconcile()).toBe(true)
    expect(b.resets).toHaveBeenCalledWith({ recipientL2Address: "0xB", networkId: "net" })
    expect(await b.reconcile()).toBe(false)

    await markPxeStoreWiped(d.storage, "net")
    expect(await b.reconcile()).toBe(true)
    d.signIn("A")
    expect(await a.reconcile()).toBe(true)
    expect(a.resets).toHaveBeenCalledTimes(2)
  })

  it("keeps other networks' wipe records and reads an unreadable record as none", async () => {
    const d = deviceStorage()
    d.m.set(PXE_STORE_WIPE_KEY, "not json")
    const a = account(d.storage, "0xA")
    expect(await a.reconcile()).toBe(false)

    const token = await markPxeStoreWiped(d.storage, "net")
    await markPxeStoreWiped(d.storage, "other")

    const record = JSON.parse(d.m.get(PXE_STORE_WIPE_KEY)!) as Record<string, string>
    expect(record.net).toBe(token)
    expect(Object.keys(record).sort()).toEqual(["net", "other"])
  })

  it("with the real deposit store, a reset whose write failed is not acknowledged, and a reload retries it", async () => {
    const RECORDS_KEY = "@obsidion/sipa-deposits/records"
    const SIPA = ("0x" + "ab".repeat(20)) as Address
    const d = deviceStorage()
    const open = () => {
      resetSingleton(SIPADepositStore as unknown as { instance: SIPADepositStore | null })
      return SIPADepositStore.get(d.storage)
    }
    await open().upsert(
      SIPA,
      {
        phase: "claimed",
        claimedInboxIndexes: ["42"],
        lastScannedBlock: "99900",
        networkId: "net",
      },
      {
        recipientL2Address: "0xA",
        messageSecret: "0x" + "11".repeat(32),
        recipientHash: "0x" + "22".repeat(32),
        recoveryAddress: "0xfd9df8ea9d7350063da52e60e7e1b6d78449786a",
        l1ChainId: 11155111,
        amount: "100",
        tokenSymbol: "DAI",
        startTime: 1000,
      },
    )
    await markPxeStoreWiped(d.storage, "net")
    const reconcile = () =>
      reconcilePxeStoreWipe({ storage: d.storage, networkId: "net", recipientL2Address: "0xA" })

    // The records write fails; the seen-token write would succeed.
    d.failing.add(RECORDS_KEY)
    await expect(reconcile()).rejects.toThrow("failed")
    expect(d.m.has("A.@obsidion/pxe-store-wipe/seen/v1")).toBe(false)

    // Reload before any other deposit write: the old tracking is what came back from disk.
    d.failing.clear()
    const reopened = open()
    await reopened.load()
    expect(reopened.get(SIPA)).toMatchObject({
      claimedInboxIndexes: ["42"],
      lastScannedBlock: "99900",
    })

    expect(await reconcile()).toBe(true)
    const persisted = JSON.parse(d.m.get(`A.${RECORDS_KEY}`)!)[SIPA.toLowerCase()]
    expect(persisted.claimedInboxIndexes).toBeUndefined()
    expect(persisted.lastScannedBlock).toBeUndefined()
    expect(persisted.rescanFromDeploy).toBe(true)
    expect(await reconcile()).toBe(false)
  })

  it("does not remember a wipe whose reset failed", async () => {
    const d = deviceStorage()
    const a = account(d.storage, "0xA")
    await markPxeStoreWiped(d.storage, "net")
    a.resets.mockRejectedValueOnce(new Error("storage full"))

    await expect(a.reconcile()).rejects.toThrow("storage full")
    expect(await a.reconcile()).toBe(true)
    expect(await a.reconcile()).toBe(false)
  })
})
