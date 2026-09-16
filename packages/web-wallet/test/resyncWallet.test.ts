import { beforeEach, describe, expect, it, vi } from "vitest"

const m = vi.hoisted(() => {
  const calls: string[] = []
  return {
    calls,
    resyncLocalChainState: vi.fn(),
    coordinator: {
      quiesce: vi.fn(async () => void calls.push("coordinator.quiesce")),
      resume: vi.fn(() => void calls.push("coordinator.resume")),
    },
    gateway: {
      quiesce: vi.fn(async () => void calls.push("gateway.quiesce")),
      resume: vi.fn(() => void calls.push("gateway.resume")),
    },
  }
})
vi.mock("@obsidion/front-core", () => ({
  WalletSyncCoordinator: m.coordinator,
  resyncLocalChainState: m.resyncLocalChainState,
}))
vi.mock("../src/features/deposit/sipaGateway", () => ({
  getSipaDepositGateway: () => m.gateway,
}))
vi.mock("../src/ui/PxeBoot", () => ({ getBootedPxeStore: () => undefined }))
vi.mock("../src/platform/storage/WebStorageAdapter", () => ({ webStorage: {} }))

import { AztecSQLiteOPFSStore } from "@aztec/kv-store/sqlite-opfs"
import {
  NO_STORE_MESSAGE,
  defaultResyncWalletDeps,
  resumeWalletSync,
  resyncWallet,
  stopWalletSync,
  type ResyncWalletDeps,
} from "../src/features/settings/resyncWallet"

const TARGET = { scope: "net:me", networkId: "net", accountAddress: "0xme" }

function deps(overrides: Partial<ResyncWalletDeps> = {}) {
  const calls: string[] = []
  const store = { delete: vi.fn(async () => void calls.push("delete")) }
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
  beforeEach(() => {
    m.resyncLocalChainState.mockReset()
    m.calls.length = 0
  })

  it("stops the transfer scanner, then the deposit sync; resume lifts both", async () => {
    await defaultResyncWalletDeps().stopSync()
    expect(m.calls).toEqual(["coordinator.quiesce", "gateway.quiesce"])
    expect(defaultResyncWalletDeps().stopSync).toBe(stopWalletSync)

    resumeWalletSync()
    expect(m.calls.slice(2)).toEqual(["coordinator.resume", "gateway.resume"])
  })

  it("stops the sync, resets the local view, deletes the open store, then reloads", async () => {
    const { d, store, calls } = deps()
    m.resyncLocalChainState.mockImplementationOnce(async (args) => {
      calls.push("local")
      await args.wipePxeStore()
    })

    await resyncWallet(TARGET, d)

    expect(m.resyncLocalChainState).toHaveBeenCalledWith(
      expect.objectContaining({ ...TARGET, storage: d.storage }),
    )
    expect(store.delete).toHaveBeenCalledTimes(1)
    expect(calls).toEqual(["stop", "local", "delete", "reload"])
  })

  it("deletes the database of a real store; a store closed first would ignore delete()", async () => {
    const sent: string[] = []
    const terminated: number[] = []
    class WorkerStub {
      onmessage: ((ev: { data: unknown }) => void) | null = null
      onerror: ((ev: { message: string }) => void) | null = null
      postMessage(req: { type: string; id: number }) {
        sent.push(req.type)
        queueMicrotask(() => this.onmessage?.({ data: { id: req.id, type: "ok" } }))
      }
      terminate() {
        terminated.push(1)
      }
    }
    vi.stubGlobal("Worker", WorkerStub)
    try {
      const log = { debug() {}, info() {}, warn() {}, error() {} } as never
      // Ephemeral: no OPFS pool lock, so the lifecycle runs entirely against the worker stub.
      const store = await AztecSQLiteOPFSStore.open(log, undefined, true)
      const { d, calls } = deps({ store })
      m.resyncLocalChainState.mockImplementationOnce(async (args) => {
        await args.wipePxeStore()
      })

      await resyncWallet(TARGET, d)

      expect(sent).toEqual(["init", "deleteDb"])
      expect(terminated).toHaveLength(1)
      expect(calls).toEqual(["stop", "reload"])

      // Closing first, as the issue text prescribed, loses the database.
      sent.length = 0
      const closedFirst = await AztecSQLiteOPFSStore.open(log, undefined, true)
      await closedFirst.close()
      await closedFirst.delete()
      expect(sent).toEqual(["init", "close"])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("refuses without an open store: nothing is stopped, cleared or wiped", async () => {
    const { d, calls } = deps({ store: undefined })

    await expect(resyncWallet(TARGET, d)).rejects.toThrow(NO_STORE_MESSAGE)
    expect(m.resyncLocalChainState).not.toHaveBeenCalled()
    expect(calls).toEqual([])
  })

  it("surfaces a failed delete and does not reload", async () => {
    const { d, store, calls } = deps()
    const busy = Object.assign(new Error("pool busy"), { name: "SqlitePoolBusyError" })
    store.delete.mockRejectedValueOnce(busy)
    m.resyncLocalChainState.mockImplementationOnce(async (args) => {
      await args.wipePxeStore()
    })

    await expect(resyncWallet(TARGET, d)).rejects.toBe(busy)
    expect(d.reload).not.toHaveBeenCalled()
    expect(calls).toEqual(["stop"])
  })
})
