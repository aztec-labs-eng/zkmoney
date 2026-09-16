import { beforeEach, describe, expect, it, vi } from "vitest"

const m = vi.hoisted(() => ({ resyncLocalChainState: vi.fn() }))
vi.mock("@obsidion/front-core", () => ({
  WalletSyncCoordinator: { stopActive: vi.fn() },
  resyncLocalChainState: m.resyncLocalChainState,
}))
vi.mock("../src/ui/PxeBoot", () => ({ getBootedPxeStore: () => undefined }))
vi.mock("../src/platform/storage/WebStorageAdapter", () => ({ webStorage: {} }))

import {
  NO_STORE_MESSAGE,
  resyncWallet,
  type ResyncWalletDeps,
} from "../src/features/settings/resyncWallet"

const TARGET = { scope: "net:me", networkId: "net", accountAddress: "0xme" }

function deps(overrides: Partial<ResyncWalletDeps> = {}) {
  const calls: string[] = []
  const store = {
    close: vi.fn(async () => void calls.push("close")),
    delete: vi.fn(async () => void calls.push("delete")),
  }
  const d: ResyncWalletDeps = {
    store,
    stopSync: vi.fn(async () => void calls.push("stop")),
    storage: {} as never,
    reload: vi.fn(() => void calls.push("reload")),
    ...overrides,
  }
  return { d, store, calls }
}

describe("resyncWallet", () => {
  beforeEach(() => m.resyncLocalChainState.mockReset())

  it("stops the sync, resets the local view, closes then deletes the store, then reloads", async () => {
    const { d, store, calls } = deps()
    m.resyncLocalChainState.mockImplementationOnce(async (args) => {
      calls.push("local")
      await args.wipePxeStore()
    })

    await resyncWallet(TARGET, d)

    expect(m.resyncLocalChainState).toHaveBeenCalledWith(
      expect.objectContaining({ ...TARGET, storage: d.storage }),
    )
    expect(store.close).toHaveBeenCalledTimes(1)
    expect(store.delete).toHaveBeenCalledTimes(1)
    expect(calls).toEqual(["stop", "local", "close", "delete", "reload"])
  })

  it("refuses without an open store: nothing is stopped, cleared or wiped", async () => {
    const { d, calls } = deps({ store: undefined })

    await expect(resyncWallet(TARGET, d)).rejects.toThrow(NO_STORE_MESSAGE)
    expect(m.resyncLocalChainState).not.toHaveBeenCalled()
    expect(calls).toEqual([])
  })

  it("surfaces a pool-lock conflict and does not reload", async () => {
    const { d, store, calls } = deps()
    const busy = Object.assign(new Error("pool busy"), { name: "SqlitePoolBusyError" })
    store.delete.mockRejectedValueOnce(busy)
    m.resyncLocalChainState.mockImplementationOnce(async (args) => {
      await args.wipePxeStore()
    })

    await expect(resyncWallet(TARGET, d)).rejects.toBe(busy)
    expect(d.reload).not.toHaveBeenCalled()
    expect(calls).toEqual(["stop", "close"])
  })
})
