// @vitest-environment node
// A later key's add: the page reads what the web's backup sheet reads and shows the screen the
// shared `selectBackupScreen` picks for it, and runs the steps the app taps.
import { WalletError } from "@obsidion/core/errors"
import {
  memoryBackend,
  memoryStore,
  openDatabase,
  type ReadonlyStore,
} from "@obsidion/front-core/headless"
import { describe, expect, it, vi } from "vitest"
import { keysRead, openKeyAdd, savedFor, tracked } from "../src/app/keyAdd"
import { homeOf } from "../src/platform/mobilePlatform"

const OWNER = "0x00000000000000000000000000000000000000aa"
const ROOT = "aa".repeat(64)
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

/** A query entry's store over `value`, which counts its refreshes. */
const entry = <T>(value: T) => {
  const store = memoryStore(value)
  return Object.assign(store.readonly, { refresh: vi.fn(), set: store.set })
}

const ONE_KEY = {
  status: "ready" as const,
  refreshing: false,
  value: {
    rows: [{ pubkeyHex: ROOT, label: "Sign-up" as const, signsHere: true }],
    authKeyCount: 1,
    owner: OWNER,
    session: ROOT,
  },
}
const NONE = { records: [], loaded: true, failed: false }

/** A Session with one key, no saved add, and reads that `over` replaces. */
function sessionOf(over: Record<string, unknown> = {}) {
  const keys = entry<unknown>(ONE_KEY)
  const ready = memoryStore({ status: "ready", value: {} }).readonly
  return {
    keys,
    session: {
      identity: memoryStore({ value: { address: "0x0a" } }).readonly,
      accountKeys: () => keys,
      backupRotations: { view: memoryStore(NONE).readonly },
      backupRotation: null,
      wallet: ready,
      operations: { view: memoryStore(NONE).readonly },
      withdrawals: { list: memoryStore({ ...NONE, hydrated: true }).readonly },
      milestones: { passed: () => memoryStore(false).readonly },
      sponsoredAllowance: {
        snapshot: memoryStore({ status: "loading" }).readonly,
        refresh: vi.fn(),
      },
      railPending: memoryStore({ status: "pending", refreshing: false }).readonly,
      balances: { view: memoryStore({}).readonly },
      backupAddRelease: () => entry({ status: "pending", refreshing: false }),
      paylinkSweep: { rescanned: memoryStore(true).readonly, recheck: vi.fn() },
      backupChainReads: () => entry({ status: "pending", refreshing: false }),
      page: {
        wallClock: memoryStore(1_000).readonly,
        now: () => 1_000,
        platform: { passkey: { base64Url: () => "" } },
      },
      ...over,
    } as never,
  }
}

/** The screen's latest value, while the test reads it. */
function watch<T>(store: ReadonlyStore<T>) {
  const stop = store.subscribe(() => {})
  return { now: () => store.get(), stop }
}

describe("tracked", () => {
  it("follows the store its computation picks, and leaves the one it stopped reading", async () => {
    const pick = memoryStore<"a" | "b">("a")
    const a = memoryStore(1)
    const b = memoryStore(2)
    const value = tracked(0, (read) => (read(pick) === "a" ? read(a) : read(b)))
    const seen = watch(value)
    expect(seen.now()).toBe(1)
    pick.set("b")
    await settle()
    expect(seen.now()).toBe(2)
    a.set(10)
    b.set(20)
    await settle()
    expect(seen.now()).toBe(20)
    seen.stop()
  })
})

describe("the add's reads", () => {
  it("name the keys' owner, the sign-up key that signs here, and a read that is out again", () => {
    expect(keysRead(undefined)).toEqual({ keys: undefined })
    expect(
      keysRead({ status: "failed", refreshing: false, error: new Error("down") } as never),
    ).toEqual({ keys: "unreadable" })
    const read = {
      keys: { keys: [{ pubkeyHex: ROOT, role: "sign-up", signsHere: true }], count: 1 },
      owner: OWNER,
    }
    expect(keysRead(ONE_KEY as never)).toEqual(read)
    expect(keysRead({ ...ONE_KEY, refreshing: true } as never)).toEqual({
      ...read,
      refreshing: true,
    })
  })

  it("find the owner's saved add, any add before the owner is read, and none while loading", () => {
    const record = { owner: OWNER.toUpperCase().replace("0X", "0x") }
    const saved = { records: [record], loaded: true, failed: false } as never
    expect(savedFor(saved, OWNER)).toBe(record)
    expect(savedFor(saved, undefined)).toBe(record)
    expect(savedFor({ records: [], loaded: false, failed: false }, OWNER)).toBe("loading")
    expect(savedFor({ records: [], loaded: true, failed: true }, OWNER)).toBe("unreadable")
  })
})

describe("openKeyAdd", () => {
  const create = vi.fn()
  const reload = vi.fn()
  const masterKey = () => new Uint8Array(32)

  it("shows the account's one key, and reads the add's conditions only once its cost opens", async () => {
    const { session } = sessionOf()
    const add = openKeyAdd({ session, masterKey, create, reload })
    const screen = watch(add.screen)
    await settle()
    expect(screen.now()).toMatchObject({ id: "keys", count: 1, add: { kind: "none" } })

    add.start()
    await settle()
    expect(screen.now()).toMatchObject({ id: "keys", add: { kind: "checking" }, starting: true })

    add.leave()
    await settle()
    expect(screen.now()).toMatchObject({ id: "keys", add: { kind: "none" } })
    screen.stop()
  })

  it("shows a key the person closed as the add's failure, and clears it on dismiss", async () => {
    const { session } = sessionOf()
    const closed = new WalletError("aborted", "the phone key prompt was closed")
    const add = openKeyAdd<string>({
      session,
      masterKey,
      create: () => Promise.reject(closed),
      reload,
    })
    const screen = watch(add.screen)
    await add.add("phoneKey")
    await settle()
    expect(screen.now()).toMatchObject({
      id: "failed",
      failure: { kind: "declined", step: "add", error: closed },
    })

    add.dismiss()
    await settle()
    expect(screen.now()).toMatchObject({ id: "keys" })
    screen.stop()
  })

  it("asks for the key the person picked", async () => {
    const { session } = sessionOf()
    const made: string[] = []
    const add = openKeyAdd<string>({
      session,
      masterKey,
      create: (key) => (made.push(key), Promise.reject(new Error("no key"))),
      reload,
    })
    await add.add("backupPasskey")
    expect(made).toEqual(["backupPasskey"])
  })

  it("reads again what the person retries: the keys, the conditions and paylinks, the records", () => {
    const { session, keys } = sessionOf()
    const add = openKeyAdd({ session, masterKey, create, reload })
    add.retryRead("keys")
    expect(keys.refresh).toHaveBeenCalledOnce()
    add.retryRead("entry")
    expect(
      (session as { paylinkSweep: { recheck(): void } }).paylinkSweep.recheck,
    ).toHaveBeenCalledOnce()
    add.retryRead("records")
    expect(reload).toHaveBeenCalledOnce()
  })

  it("keeps the account's records for the key set's address before its funding goes", async () => {
    const database = openDatabase(memoryBackend())
    const keySet = "0x0b"
    const record = {
      owner: OWNER,
      attemptId: "a1",
      phase: "published",
      backup: { credentialId: "phone" },
      plan: { address: keySet },
      fundings: [],
    }
    const { session } = sessionOf({
      database,
      namespace: { id: "0x0a", prefix: "activity/0x0a/" },
      backupRotations: { view: memoryStore({ ...NONE, records: [record] }).readonly },
      backupRotation: { deps: () => ({ ready: async () => ({}) }) },
    })
    const add = openKeyAdd({ session, masterKey, create, reload })
    expect(await homeOf(database, keySet)).toBe(keySet)

    await add.fund()

    expect(await homeOf(database, keySet)).toBe("0x0a")
  })
})
