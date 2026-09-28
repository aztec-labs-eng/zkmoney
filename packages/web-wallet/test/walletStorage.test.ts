import { afterEach, describe, expect, it, vi } from "vitest"
import {
  adoptLegacyKeys,
  importMarker,
  setActiveRollup,
  setImportMarker,
} from "../src/platform/storage/rollupStorage"
import {
  closeWalletStore,
  isWalletOpenElsewhere,
  leavePage,
  openWalletStore,
  walletStorage,
  walletStoreIsPersistent,
} from "../src/platform/storage/walletStorage"
import { Network } from "@obsidion/core/constants"
import { sandboxProfile } from "./fixtures/sandboxProfile"
import { testWalletDbs } from "./support/fakeWalletDb"

const dbs = testWalletDbs()
const ROLLUP = "1821665230"

function deferred() {
  let resolve!: () => void
  let reject!: (e: unknown) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function reopen(version = ROLLUP, persistent = true) {
  await closeWalletStore()
  setActiveRollup(version)
  await openWalletStore(version, { persistent })
}

/** Counts the backend's opens; `failFirst` makes the first one throw its error. */
function countOpens(failFirst?: () => Error) {
  const open = dbs.open.bind(dbs)
  let count = 0
  dbs.open = async (version, persistent) => {
    count++
    if (count === 1 && failFirst) throw failFirst()
    return open(version, persistent)
  }
  return {
    attempts: () => count,
    restore: () => {
      delete (dbs as { open?: unknown }).open
    },
  }
}

type LockInfo = { name: string; clientId: string }

function stubLocks(held: LockInfo[] | undefined) {
  const locks = navigator.locks as LockManager & { query?: unknown }
  const original = locks.query
  Object.defineProperty(locks, "query", {
    configurable: true,
    value: held === undefined ? undefined : async () => ({ held, pending: [] }),
  })
  return () => Object.defineProperty(locks, "query", { configurable: true, value: original })
}

afterEach(() => {
  localStorage.clear()
  setActiveRollup(sandboxProfile().shared.rollupVersion)
})

describe("walletStorage writes", () => {
  it("serves a write at once and saves it by the next flush", async () => {
    walletStorage.setItem("k", "v")
    expect(walletStorage.getItem("k")).toBe("v")
    await walletStorage.flush()
    expect(walletStorage.getCommitted("k")).toBe("v")
  })

  it("resolves a committing write only once the database has it", async () => {
    await reopen()
    const gate = deferred()
    dbs.onApply = () => gate.promise
    let settled = false
    const write = walletStorage.commitItem("k", "v").then(() => (settled = true))
    await Promise.resolve()
    expect(settled).toBe(false)
    expect(dbs.db(ROLLUP).state.get("k")).toBeUndefined()
    gate.resolve()
    await write
    expect(dbs.db(ROLLUP).state.get("k")).toBe("v")
  })

  it("rejects a failed committing write and serves the previous value", async () => {
    await walletStorage.commitItem("k", "old")
    dbs.onApply = () => {
      throw new Error("disk")
    }
    await expect(walletStorage.commitItem("k", "new")).rejects.toThrow("disk")
    expect(walletStorage.getItem("k")).toBe("old")
  })

  it("keeps the later write when the earlier of two fails", async () => {
    await reopen()
    await walletStorage.commitItem("k", "old")
    let call = 0
    dbs.onApply = () => {
      if (call++ === 0) throw new Error("A")
    }
    const a = walletStorage.commitItem("k", "A")
    const b = walletStorage.commitItem("k", "B")
    await expect(a).rejects.toThrow("A")
    await b
    expect(walletStorage.getItem("k")).toBe("B")
    expect(dbs.db(ROLLUP).state.get("k")).toBe("B")
  })

  it("falls back to the saved value when both of two writes fail", async () => {
    await reopen()
    await walletStorage.commitItem("k", "old")
    dbs.onApply = () => {
      throw new Error("disk")
    }
    const a = walletStorage.commitItem("k", "A")
    const b = walletStorage.commitItem("k", "B")
    await expect(a).rejects.toThrow()
    await expect(b).rejects.toThrow()
    expect(walletStorage.getItem("k")).toBe("old")
    expect(dbs.db(ROLLUP).state.get("k")).toBe("old")
  })

  it("commits a batch as one transaction, all or nothing", async () => {
    await reopen()
    await walletStorage.commitTransaction([
      ["a", "1"],
      ["b", "2"],
      ["c", "3"],
    ])
    dbs.onApply = () => {
      throw new Error("disk")
    }
    await expect(
      walletStorage.batch(() => {
        walletStorage.removeItem("a")
        walletStorage.removeItem("b")
        walletStorage.removeItem("c")
      }),
    ).rejects.toThrow()
    expect(walletStorage.keys().sort()).toEqual(["a", "b", "c"])
    expect([...dbs.db(ROLLUP).state.keys()].sort()).toEqual(["a", "b", "c"])
  })

  it("persists interleaved background and committing writes in call order", async () => {
    await reopen()
    walletStorage.setItem("k", "1")
    const second = walletStorage.commitItem("k", "2")
    walletStorage.setItem("k", "3")
    await second
    await walletStorage.flush()
    expect(dbs.db(ROLLUP).state.get("k")).toBe("3")
  })

  it("reports a lost background write at the next flush", async () => {
    dbs.onApply = () => {
      throw new Error("disk")
    }
    vi.spyOn(console, "error").mockImplementation(() => {})
    walletStorage.setItem("k", "v")
    await expect(walletStorage.flush()).rejects.toThrow("disk")
    await expect(walletStorage.flush()).resolves.toBeUndefined()
  })

  it("flushes writes queued while it was waiting, not only those queued before it", async () => {
    await reopen()
    const held = deferred()
    let first = true
    dbs.onApply = async () => {
      if (!first) return
      first = false
      await held.promise
    }
    walletStorage.setItem("a", "1")
    let flushed = false
    const flush = walletStorage.flush().then(() => (flushed = true))
    walletStorage.setItem("b", "2")
    held.resolve()
    await flush
    expect(flushed).toBe(true)
    expect(dbs.db(ROLLUP).state.get("b")).toBe("2")
  })

  it("settles a nested batch with the enclosing transaction", async () => {
    await reopen()
    dbs.onApply = () => {
      throw new Error("disk")
    }
    let inner: Promise<void> | undefined
    const outer = walletStorage.batch(() => {
      walletStorage.setItem("a", "1")
      inner = walletStorage.batch(() => walletStorage.setItem("b", "2"))
    })
    await expect(outer).rejects.toThrow("disk")
    await expect(inner!).rejects.toThrow("disk")
  })

  it("refuses a batch whose write is asynchronous, leaving nothing queued", () => {
    const write = (async () => {}) as unknown as () => void
    expect(() => walletStorage.batch(write)).toThrow(/synchronous/)
    expect(walletStorage.keys()).toEqual([])
  })

  it("keeps call order when a committing write runs inside a batch", async () => {
    await reopen()
    let joined: Promise<void> | undefined
    await walletStorage.batch(() => {
      walletStorage.setItem("k", "first")
      joined = walletStorage.commitItem("k", "second")
    })
    await joined
    expect(dbs.db(ROLLUP).state.get("k")).toBe("second")
  })

  it("lands queued writes before closing, and keeps a closed store's failures out of the next", async () => {
    await reopen()
    const held = deferred()
    dbs.onApply = () => held.promise
    walletStorage.setItem("k", "v")
    const closing = closeWalletStore()
    held.resolve()
    await closing
    expect(dbs.db(ROLLUP).state.get("k")).toBe("v")
    dbs.onApply = undefined
    await reopen()
    await expect(walletStorage.flush()).resolves.toBeUndefined()
  })

  it("refuses reads before the store opens", async () => {
    await closeWalletStore()
    expect(() => walletStorage.getItem("k")).toThrow(/before the wallet store opened/)
  })
})

describe("leavePage", () => {
  it("leaves once every queued write is saved", async () => {
    await reopen()
    const assign = vi.fn()
    vi.stubGlobal("location", { assign })
    try {
      walletStorage.setItem("k", "v")
      await leavePage("/claim")
      expect(assign).toHaveBeenCalledWith("/claim")
      expect(dbs.db(ROLLUP).state.get("k")).toBe("v")
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("waits out a slow queue as long as writes keep being saved", async () => {
    await reopen()
    vi.useFakeTimers()
    const assign = vi.fn()
    vi.stubGlobal("location", { assign })
    dbs.onApply = () => new Promise<void>((resolve) => setTimeout(resolve, 3_000))
    try {
      walletStorage.setItem("a", "1")
      walletStorage.setItem("b", "2")
      walletStorage.setItem("c", "3")
      const leaving = leavePage("/claim")
      // Nine seconds of saving, never five without one.
      await vi.advanceTimersByTimeAsync(8_000)
      expect(assign).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1_000)
      await leaving
      expect(assign).toHaveBeenCalledWith("/claim")
      expect(dbs.db(ROLLUP).state.get("c")).toBe("3")
    } finally {
      dbs.onApply = undefined
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  })

  it("still leaves when no write has been saved within the stall bound", async () => {
    await reopen()
    vi.useFakeTimers()
    const assign = vi.fn()
    vi.stubGlobal("location", { assign })
    vi.spyOn(console, "error").mockImplementation(() => {})
    let answer!: () => void
    dbs.onApply = () => new Promise<void>((resolve) => (answer = resolve))
    try {
      walletStorage.setItem("k", "v")
      const leaving = leavePage("/claim")
      await vi.advanceTimersByTimeAsync(4_999)
      expect(assign).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      await leaving
      expect(assign).toHaveBeenCalledWith("/claim")
    } finally {
      answer()
      dbs.onApply = undefined
      await walletStorage.flush()
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  })
})

describe("openWalletStore", () => {
  it("opens one database after another when asked for two at once", async () => {
    await closeWalletStore()
    const seven = openWalletStore("7", { persistent: true })
    const nine = openWalletStore("9", { persistent: true })
    await seven
    await nine
    expect(dbs.db("7").held).toBe(false)
    expect(dbs.db("9").held).toBe(true)
  })

  it("resolves a joining open only once the import has finished", async () => {
    await closeWalletStore()
    localStorage.setItem(`rollup.${ROLLUP}.webwallet.identity`, "x")
    const held = deferred()
    dbs.onApply = () => held.promise
    const first = openWalletStore(ROLLUP, { persistent: true })
    await Promise.resolve()
    let joinedDone = false
    const joined = openWalletStore(ROLLUP, { persistent: true }).then(() => (joinedDone = true))
    await new Promise((r) => setTimeout(r, 0))
    expect(joinedDone).toBe(false)
    held.resolve()
    await first
    await joined
    expect(walletStorage.getItem("webwallet.identity")).toBe("x")
  })

  it("opens only after a close that is still landing writes", async () => {
    await reopen("7")
    const held = deferred()
    dbs.onApply = () => held.promise
    walletStorage.setItem("k", "v")
    const closing = closeWalletStore()
    const opening = openWalletStore("9", { persistent: true })
    held.resolve()
    await closing
    await opening
    dbs.onApply = undefined
    expect(dbs.db("7").held).toBe(false)
    expect(dbs.db("9").held).toBe(true)
    walletStorage.setItem("x", "1")
    await walletStorage.flush()
    expect(dbs.db("9").state.get("x")).toBe("1")
  })

  it("ends open when an open follows a close queued behind an earlier open", async () => {
    await closeWalletStore()
    const first = openWalletStore(ROLLUP, { persistent: true })
    const closing = closeWalletStore()
    const second = openWalletStore(ROLLUP, { persistent: true })
    await Promise.all([first, closing, second])
    expect(dbs.db(ROLLUP).held).toBe(true)
    expect(walletStorage.getItem("k")).toBeNull()
  })

  it("does not install a handle when a close lands while it is opening", async () => {
    await closeWalletStore()
    const opening = openWalletStore(ROLLUP, { persistent: true })
    const closing = closeWalletStore()
    await opening
    await closing
    expect(dbs.db(ROLLUP).held).toBe(false)
    expect(() => walletStorage.getItem("k")).toThrow(/before the wallet store opened/)
  })

  it("opens the rollup's own database, which another rollup's tab does not block", async () => {
    await reopen("9")
    expect(walletStoreIsPersistent()).toBe(true)
    expect(dbs.db("9").held).toBe(true)
    const other = await dbs.open("7", true)
    await other.close()
  })

  it("fails as already open when another document holds the database, with no second try", async () => {
    await closeWalletStore()
    const other = await dbs.open(ROLLUP, true)
    const { attempts, restore } = countOpens()
    try {
      const error = await openWalletStore(ROLLUP, { persistent: true }).catch((e: unknown) => e)
      expect(isWalletOpenElsewhere(error)).toBe(true)
      expect(attempts()).toBe(1)
    } finally {
      restore()
      await other.close()
    }
  })

  it("tries again when an open fails for a reason other than a held database", async () => {
    await closeWalletStore()
    vi.useFakeTimers()
    const { attempts, restore } = countOpens(() => new Error("access handles still held"))
    try {
      const opening = openWalletStore(ROLLUP, { persistent: true })
      await vi.advanceTimersByTimeAsync(1_000)
      await opening
      expect(attempts()).toBe(2)
      expect(dbs.db(ROLLUP).held).toBe(true)
    } finally {
      restore()
      vi.useRealTimers()
    }
  })

  it("releases the database when the open fails after acquiring it, so a retry succeeds", async () => {
    await closeWalletStore()
    localStorage.setItem(`rollup.${ROLLUP}.webwallet.identity`, "{}")
    dbs.onApply = () => {
      throw new Error("disk")
    }
    await expect(openWalletStore(ROLLUP, { persistent: true })).rejects.toThrow("disk")
    expect(dbs.db(ROLLUP).held).toBe(false)
    dbs.onApply = undefined
    await openWalletStore(ROLLUP, { persistent: true })
    expect(walletStorage.getItem("webwallet.identity")).toBe("{}")
  })

  it("keeps an in-memory store away from localStorage", async () => {
    await closeWalletStore()
    localStorage.setItem(`rollup.${ROLLUP}.webwallet.identity`, "{}")
    await openWalletStore(ROLLUP, { persistent: false })
    expect(walletStoreIsPersistent()).toBe(false)
    expect(walletStorage.getItem("webwallet.identity")).toBeNull()
    expect(localStorage.getItem(`rollup.${ROLLUP}.webwallet.identity`)).toBe("{}")
    expect(importMarker(ROLLUP)).toBeNull()
  })
})

describe("partition import", () => {
  it("moves the rollup's partition into its database once and marks it done", async () => {
    await closeWalletStore()
    localStorage.setItem(`rollup.${ROLLUP}.webwallet.storageId`, "s")
    localStorage.setItem(`rollup.${ROLLUP}.obsidion.s.contacts`, "[1]")
    localStorage.setItem("zkm_bid", "device")
    await openWalletStore(ROLLUP, { persistent: true })
    expect(walletStorage.getItem("webwallet.storageId")).toBe("s")
    expect(dbs.db(ROLLUP).state.get("obsidion.s.contacts")).toBe("[1]")
    expect(dbs.db(ROLLUP).imported).toBe(true)
    expect(localStorage.getItem(`rollup.${ROLLUP}.webwallet.storageId`)).toBeNull()
    expect(localStorage.getItem("zkm_bid")).toBe("device")
    expect(importMarker(ROLLUP)).toBe("done")
  })

  it("carries a pre-partition browser through the sweep and then the import", async () => {
    await closeWalletStore()
    localStorage.setItem("webwallet.identity", '{"address":"0x1"}')
    localStorage.setItem("webwallet.msk", "cached")
    setActiveRollup(ROLLUP)
    adoptLegacyKeys(Network.TESTNET)
    await openWalletStore(ROLLUP, { persistent: true })
    expect(walletStorage.getItem("webwallet.identity")).toBe('{"address":"0x1"}')
    expect(walletStorage.getItem("webwallet.msk")).toBeNull()
  })

  it("keeps a value already in the database over the partition's copy", async () => {
    dbs.db(ROLLUP).state.set("webwallet.identity", "db")
    await closeWalletStore()
    localStorage.setItem(`rollup.${ROLLUP}.webwallet.identity`, "ls")
    await openWalletStore(ROLLUP, { persistent: true })
    expect(walletStorage.getItem("webwallet.identity")).toBe("db")
    expect(localStorage.getItem(`rollup.${ROLLUP}.webwallet.identity`)).toBeNull()
  })

  it("leaves another rollup's partition alone until that rollup boots", async () => {
    await closeWalletStore()
    localStorage.setItem("rollup.7.webwallet.identity", "seven")
    await reopen("9")
    expect(localStorage.getItem("rollup.7.webwallet.identity")).toBe("seven")
    await reopen("7")
    expect(walletStorage.getItem("webwallet.identity")).toBe("seven")
  })

  it("fails the boot before removing anything when the import does not commit", async () => {
    await closeWalletStore()
    localStorage.setItem(`rollup.${ROLLUP}.webwallet.identity`, "x")
    dbs.onApply = () => {
      throw new Error("disk")
    }
    await expect(openWalletStore(ROLLUP, { persistent: true })).rejects.toThrow("disk")
    expect(localStorage.getItem(`rollup.${ROLLUP}.webwallet.identity`)).toBe("x")
    expect(importMarker(ROLLUP)).toBe("pending")
    dbs.onApply = undefined
    await openWalletStore(ROLLUP, { persistent: true })
    expect(walletStorage.getItem("webwallet.identity")).toBe("x")
  })

  it("drops partition keys written after the import instead of importing them", async () => {
    await reopen()
    await closeWalletStore()
    localStorage.setItem(`rollup.${ROLLUP}.webwallet.msk`, "late")
    await openWalletStore(ROLLUP, { persistent: true })
    expect(walletStorage.getItem("webwallet.msk")).toBeNull()
    expect(localStorage.getItem(`rollup.${ROLLUP}.webwallet.msk`)).toBeNull()
  })

  it("keeps its marker through an older build's sweep", async () => {
    await reopen()
    await closeWalletStore()
    adoptLegacyKeys(Network.TESTNET)
    expect(importMarker(ROLLUP)).toBe("done")
    localStorage.setItem(`rollup.${ROLLUP}.webwallet.msk`, "late")
    await openWalletStore(ROLLUP, { persistent: true })
    expect(walletStorage.getItem("webwallet.msk")).toBeNull()
  })

  it("resumes from the database flag when the done marker never landed", async () => {
    await reopen()
    await closeWalletStore()
    localStorage.removeItem(`zkm_wallet_imported.${ROLLUP}`)
    localStorage.setItem(`rollup.${ROLLUP}.webwallet.msk`, "stray")
    await openWalletStore(ROLLUP, { persistent: true })
    expect(walletStorage.getItem("webwallet.msk")).toBeNull()
    expect(importMarker(ROLLUP)).toBe("done")
  })

  it("imports again when only the pending marker survived", async () => {
    await closeWalletStore()
    setImportMarker(ROLLUP, "pending")
    localStorage.setItem(`rollup.${ROLLUP}.webwallet.identity`, "x")
    await openWalletStore(ROLLUP, { persistent: true })
    expect(walletStorage.getItem("webwallet.identity")).toBe("x")
    expect(importMarker(ROLLUP)).toBe("done")
  })

  it("never imports once done, even into a database recreated empty", async () => {
    await reopen()
    await closeWalletStore()
    dbs.stored.delete(ROLLUP)
    localStorage.setItem(`rollup.${ROLLUP}.webwallet.msk`, "stray")
    await openWalletStore(ROLLUP, { persistent: true })
    expect(walletStorage.getItem("webwallet.msk")).toBeNull()
  })

  it("imports without the pending marker when localStorage is full, and lands done after", async () => {
    await closeWalletStore()
    localStorage.setItem(`rollup.${ROLLUP}.webwallet.identity`, "x")
    const setItem = Storage.prototype.setItem
    let refusals = 0
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k, v) {
      if (k.startsWith("zkm_wallet_imported.") && v === "pending") {
        refusals++
        throw new DOMException("full", "QuotaExceededError")
      }
      return setItem.call(this, k, v)
    })
    vi.spyOn(console, "warn").mockImplementation(() => {})
    await openWalletStore(ROLLUP, { persistent: true })
    expect(refusals).toBe(1)
    expect(walletStorage.getItem("webwallet.identity")).toBe("x")
    expect(importMarker(ROLLUP)).toBe("done")
    vi.restoreAllMocks()
  })

  describe("older-build pages", () => {
    it("stops as already open when a page without a wallet lock holds a pool lock", async () => {
      await closeWalletStore()
      localStorage.setItem(`rollup.${ROLLUP}.webwallet.identity`, "x")
      const restore = stubLocks([
        { name: `aztec.sqlite-opfs.pool:.aztec-kv-wallet_${ROLLUP}`, clientId: "me" },
        { name: "aztec.sqlite-opfs.pool:.aztec-kv-pxe-0xabc", clientId: "old" },
      ])
      try {
        const error = await openWalletStore(ROLLUP, { persistent: true }).catch((e: unknown) => e)
        expect(isWalletOpenElsewhere(error)).toBe(true)
        expect(localStorage.getItem(`rollup.${ROLLUP}.webwallet.identity`)).toBe("x")
      } finally {
        restore()
      }
    })

    it("imports when the only pool locks are this page's own", async () => {
      await closeWalletStore()
      localStorage.setItem(`rollup.${ROLLUP}.webwallet.identity`, "x")
      const restore = stubLocks([
        { name: `aztec.sqlite-opfs.pool:.aztec-kv-wallet_${ROLLUP}`, clientId: "me" },
      ])
      try {
        await openWalletStore(ROLLUP, { persistent: true })
        expect(walletStorage.getItem("webwallet.identity")).toBe("x")
      } finally {
        restore()
      }
    })

    it("imports while a new-build tab on another rollup holds its wallet and PXE locks", async () => {
      await closeWalletStore()
      localStorage.setItem("rollup.9.webwallet.identity", "x")
      const restore = stubLocks([
        { name: "aztec.sqlite-opfs.pool:.aztec-kv-wallet_9", clientId: "me" },
        { name: "aztec.sqlite-opfs.pool:.aztec-kv-wallet_7", clientId: "tab7" },
        { name: "aztec.sqlite-opfs.pool:.aztec-kv-pxe-0x7", clientId: "tab7" },
      ])
      try {
        setActiveRollup("9")
        await openWalletStore("9", { persistent: true })
        expect(walletStorage.getItem("webwallet.identity")).toBe("x")
      } finally {
        restore()
      }
    })

    it("imports when the browser cannot list locks", async () => {
      await closeWalletStore()
      localStorage.setItem(`rollup.${ROLLUP}.webwallet.identity`, "x")
      const restore = stubLocks(undefined)
      try {
        await openWalletStore(ROLLUP, { persistent: true })
        expect(walletStorage.getItem("webwallet.identity")).toBe("x")
      } finally {
        restore()
      }
    })
  })
})
