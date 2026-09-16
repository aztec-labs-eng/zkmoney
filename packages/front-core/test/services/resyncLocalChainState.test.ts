import { describe, expect, it, vi } from "vitest"
import type { IStorageAdapter } from "../../src/core/storages/adapter"
import { resyncLocalChainState } from "../../src/core/services/resyncLocalChainState"

const ME = "0x" + "AA".repeat(32)
const CURSOR_KEY = `@obsidion/transfer-scan/cursor/v1/net/${ME.toLowerCase()}`

function memStorage(seed: Record<string, string>) {
  const m = new Map(Object.entries(seed))
  const storage: IStorageAdapter = {
    getItem: async (k) => m.get(k) ?? null,
    setItem: async (k, v) => void m.set(k, v),
    removeItem: async (k) => void m.delete(k),
    clear: async () => m.clear(),
  }
  return { storage, m }
}

function harness() {
  const { storage, m } = memStorage({
    [CURSOR_KEY]: "4242",
    "@obsidion/transfer-scan/cursor/v1/net/0xother": "7",
    "contacts": "[]",
    "identity": "me",
    "notifications": "[]",
  })
  const order: string[] = []
  const balances = { clearScope: vi.fn(async (_scope: string) => void order.push("balances")) }
  const transactions = { clearNoteDropped: vi.fn(async () => void order.push("flags")) }
  const sipaDeposits = {
    resetClaimTracking: vi.fn(
      async (_filter: { recipientL2Address: string; networkId: string }) => {
        order.push("deposits")
        return 1
      },
    ),
  }
  const wipePxeStore = vi.fn(async () => void order.push("wipe"))
  const run = () =>
    resyncLocalChainState({
      wipePxeStore,
      storage,
      scope: "net:me",
      networkId: "net",
      accountAddress: ME,
      stores: { balances, transactions, sipaDeposits },
    })
  return { run, m, order, balances, transactions, sipaDeposits, wipePxeStore }
}

describe("resyncLocalChainState", () => {
  it("clears exactly the cursor, the scope's balance rows, the flags and the account's deposit claim tracking, then wipes the store last", async () => {
    const h = harness()
    await h.run()

    expect(h.m.has(CURSOR_KEY)).toBe(false)
    expect(h.balances.clearScope).toHaveBeenCalledWith("net:me")
    expect(h.transactions.clearNoteDropped).toHaveBeenCalledTimes(1)
    expect(h.sipaDeposits.resetClaimTracking).toHaveBeenCalledWith({
      recipientL2Address: ME,
      networkId: "net",
    })
    expect(h.wipePxeStore).toHaveBeenCalledTimes(1)
    expect(h.order).toEqual(["balances", "flags", "deposits", "wipe"])
  })

  it("leaves other accounts' cursors, contacts, identity and notifications alone", async () => {
    const h = harness()
    await h.run()

    expect(h.m.get("@obsidion/transfer-scan/cursor/v1/net/0xother")).toBe("7")
    expect(h.m.get("contacts")).toBe("[]")
    expect(h.m.get("identity")).toBe("me")
    expect(h.m.get("notifications")).toBe("[]")
  })

  it("propagates a store wipe failure after the local rows were cleared", async () => {
    const h = harness()
    h.wipePxeStore.mockRejectedValueOnce(new Error("pool busy"))

    await expect(h.run()).rejects.toThrow("pool busy")
    expect(h.m.has(CURSOR_KEY)).toBe(false)
  })
})
