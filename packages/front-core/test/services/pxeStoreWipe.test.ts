import { describe, expect, it, vi } from "vitest"
import type { IStorageAdapter } from "../../src/core/storages/adapter"
import {
  PXE_STORE_WIPE_KEY,
  markPxeStoreWiped,
  reconcilePxeStoreWipe,
} from "../../src/core/services/pxeStoreWipe"

/** The web adapter's shape: the wipe record is device-wide, every other key lives under the signed-in account. */
function deviceStorage() {
  const m = new Map<string, string>()
  let account = "A"
  const scoped = (k: string) => (k === PXE_STORE_WIPE_KEY ? k : `${account}.${k}`)
  const storage: IStorageAdapter = {
    getItem: async (k) => m.get(scoped(k)) ?? null,
    setItem: async (k, v) => void m.set(scoped(k), v),
    removeItem: async (k) => void m.delete(scoped(k)),
    clear: async () => m.clear(),
  }
  return { storage, m, signIn: (id: string) => void (account = id) }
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
