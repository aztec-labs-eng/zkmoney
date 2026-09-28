/**
 * Wallet state for the active rollup, in its own SQLite database (`wallet_<rollupVersion>`) on
 * OPFS. Reads are synchronous, served from an in-memory copy loaded when the store opens. Writes
 * update that copy at once and commit to the database in call order: `setItem` / `removeItem` move
 * on, `commit*` resolve once the write is saved and reject when it fails. A failed write is dropped,
 * so reads never show a value the database will not hold.
 *
 * The database takes an exclusive per-directory lock for the page's lifetime, so a second document
 * on the same rollup fails to open it and stops at boot. Without OPFS (Safari Private Browsing) and
 * in demo mode the database is in memory and nothing persistent is touched.
 */
import { createLogger } from "@aztec/foundation/log"
import { NoRetryError, makeBackoff, retry } from "@aztec/foundation/retry"
import {
  AztecSQLiteOPFSStore,
  deleteStore,
  listStores,
  storePoolDirectory,
} from "@aztec/kv-store/sqlite-opfs"
import {
  clearImportMarker,
  importMarker,
  partitionEntries,
  removePartitionKeys,
  setImportMarker,
} from "./rollupStorage"

/** One write: a value, or `null` for a removal. */
export type WalletOp = readonly [key: string, value: string | null]

/** The database surface the module uses; the test suite substitutes an in-memory one. */
export interface WalletDb {
  readonly persistent: boolean
  load(): Promise<{ state: Map<string, string>; imported: boolean }>
  /** Applies `ops` (and sets the imported flag when asked) as one transaction. */
  apply(ops: readonly WalletOp[], markImported?: boolean): Promise<void>
  close(): Promise<void>
}

export interface WalletDbBackend {
  open(version: string, persistent: boolean): Promise<WalletDb>
  /** Rollup versions that have a persistent wallet database on this origin. */
  list(): Promise<string[]>
}

const DB_PREFIX = "wallet_"
const POOL_LOCK_PREFIX = "aztec.sqlite-opfs.pool:"
const WALLET_POOL_LOCK_PREFIX = `${POOL_LOCK_PREFIX}${storePoolDirectory(DB_PREFIX)}`

const opfsBackend: WalletDbBackend = {
  async open(version, persistent) {
    const log = createLogger("web-wallet:wallet-store")
    const name = `${DB_PREFIX}${version}`
    const store = persistent
      ? await AztecSQLiteOPFSStore.open(log, name, false, storePoolDirectory(name))
      : await AztecSQLiteOPFSStore.open(log, undefined, true)
    const state = store.openMap<string, string>("state")
    const meta = store.openMap<string, boolean>("meta")
    return {
      persistent,
      async load() {
        const entries = new Map<string, string>()
        for await (const [key, value] of state.entriesAsync()) entries.set(key, value)
        return { state: entries, imported: (await meta.getAsync("imported")) === true }
      },
      apply(ops, markImported) {
        return store.transactionAsync(async () => {
          for (const [key, value] of ops) {
            if (value === null) await state.delete(key)
            else await state.set(key, value)
          }
          if (markImported) await meta.set("imported", true)
        })
      },
      close: () => store.close(),
    }
  },
  async list() {
    return (await listStores())
      .filter((name) => name.startsWith(DB_PREFIX))
      .map((name) => name.slice(DB_PREFIX.length))
  },
}

/** Another document holds this rollup's wallet database, or an older build is running on the origin. */
export class WalletOpenElsewhereError extends Error {
  constructor() {
    super("zk.money is already open in another tab")
    this.name = "WalletOpenElsewhereError"
  }
}

/** A logout found another rollup's database held by another tab and removed nothing. */
export class OtherTabsOpenError extends Error {
  constructor() {
    super("Close your other zk.money tabs, then log out again.")
    this.name = "OtherTabsOpenError"
  }
}

export function isWalletOpenElsewhere(e: unknown): boolean {
  return (
    e instanceof Error &&
    (e.name === "SqlitePoolBusyError" || e.name === "WalletOpenElsewhereError")
  )
}

type Entry = { ops: WalletOp[]; settled: Promise<void> }

type StoreState = {
  backend: WalletDbBackend
  db?: WalletDb
  version?: string
  opening?: Promise<void>
  openingTarget?: string
  /** Opens and closes, chained; `lifecycleBusy` counts those not yet settled. */
  lifecycle: Promise<void>
  lifecycleBusy: number
  /** Advances on every close, so late callbacks from a closed store touch nothing. */
  generation: number
  committed: Map<string, string>
  pending: Entry[]
  chain: Promise<void>
  lostWrite?: unknown
  /** The open `batch`, whose writes join one transaction. */
  batch?: Entry
}

/** One store per page, shared by every instance of this module. */
const STORE_STATE = Symbol.for("zk.money/wallet-store")
const store: StoreState = ((globalThis as { [STORE_STATE]?: StoreState })[STORE_STATE] ??= {
  backend: opfsBackend,
  generation: 0,
  lifecycle: Promise.resolve(),
  lifecycleBusy: 0,
  committed: new Map(),
  pending: [],
  chain: Promise.resolve(),
})

const bootOrderError = () =>
  new Error(
    "wallet storage used before the wallet store opened — it opens in resolveBootConfig(), once the " +
      "profile names the rollup.",
  )

function openDb(): WalletDb {
  if (!store.db) throw bootOrderError()
  return store.db
}

/**
 * Opens `wallet_<version>`; a call for the database already open or opening joins it, and a call
 * for another one waits its turn. It resolves once the store is fully ready. A persistent store
 * also imports the rollup's `localStorage` partition; the caller holds the migration lock around
 * it.
 */
export function openWalletStore(
  version: string,
  { persistent }: { persistent: boolean },
): Promise<void> {
  const target = `${version}:${persistent}`
  if (store.opening && store.openingTarget === target) return store.opening
  if (
    !store.lifecycleBusy &&
    store.db &&
    store.version === version &&
    store.db.persistent === persistent
  ) {
    return Promise.resolve()
  }
  const run = inLifecycle(() => openNow(version, persistent))
  store.opening = run
  store.openingTarget = target
  const settle = () => {
    if (store.opening !== run) return
    store.opening = undefined
    store.openingTarget = undefined
  }
  run.then(settle, settle)
  return run
}

/** Opens and closes run one at a time, in call order, so neither can act on the other's handle. */
function inLifecycle(task: () => Promise<void>): Promise<void> {
  store.lifecycleBusy++
  const run = store.lifecycle.then(task).finally(() => store.lifecycleBusy--)
  store.lifecycle = run.catch(() => {})
  return run
}

/** Seconds between attempts at an open that failed for a reason other than a held database. */
const OPEN_BACKOFF_S = [1, 1, 2]

/**
 * A document that was just left can still hold its OPFS handles for a moment after its lock is
 * gone, so an open that fails for any reason but a held database is tried again, briefly. A held
 * database fails at once: that is another tab, and it will not go away.
 */
async function openDatabase(version: string, persistent: boolean): Promise<WalletDb> {
  try {
    return await retry(
      () =>
        store.backend.open(version, persistent).catch((e: unknown) => {
          throw isWalletOpenElsewhere(e) ? new NoRetryError(String(e), { cause: e }) : e
        }),
      "wallet store open",
      makeBackoff(OPEN_BACKOFF_S),
    )
  } catch (e) {
    throw e instanceof NoRetryError && e.cause !== undefined ? e.cause : e
  }
}

async function openNow(version: string, persistent: boolean): Promise<void> {
  if (store.db && store.version === version && store.db.persistent === persistent) return
  await closeNow()
  const db = await openDatabase(version, persistent)
  try {
    const loaded = await db.load()
    store.committed = loaded.state
    if (persistent) await importPartition(db, version, loaded.imported)
    store.db = db
    store.version = version
    await applyTestSeed()
    testHook?.opened()
  } catch (e) {
    if (store.db === db) resetState()
    await db.close().catch(() => {})
    throw e
  }
}

/** Closes the store after any open or close before it; a later `openWalletStore` starts clean. */
export function closeWalletStore(): Promise<void> {
  // A later open must not join one queued before this close.
  store.opening = undefined
  store.openingTarget = undefined
  return inLifecycle(closeNow)
}

/** Queued writes land before the handle closes; nothing from this store reaches the next one. */
async function closeNow(): Promise<void> {
  const db = store.db
  if (!db) return resetState()
  store.db = undefined
  await drainQueue()
  resetState()
  await db.close()
}

function resetState(): void {
  store.db = undefined
  store.version = undefined
  store.committed = new Map()
  store.pending = []
  store.chain = Promise.resolve()
  store.lostWrite = undefined
  store.generation++
}

/** Waits until no write is queued, including writes queued while waiting. */
async function drainQueue(): Promise<void> {
  for (;;) {
    const chain = store.chain
    await chain
    if (store.chain === chain) return
  }
}

export function walletStoreIsPersistent(): boolean {
  return store.db?.persistent ?? false
}

function view(): Map<string, string | null> {
  const merged = new Map<string, string | null>(store.committed)
  for (const { ops } of store.pending) for (const [key, value] of ops) merged.set(key, value)
  return merged
}

function enqueue(ops: readonly WalletOp[]): Promise<void> {
  // A write inside a batch joins it, so the batch keeps call order and one outcome.
  if (store.batch) {
    store.batch.ops.push(...intercept(ops))
    return store.batch.settled
  }
  const entry: Entry = { ops: intercept(ops), settled: Promise.resolve() }
  store.pending.push(entry)
  return commitEntry(entry)
}

function commitEntry(entry: Entry): Promise<void> {
  const db = openDb()
  const generation = store.generation
  const { ops } = entry
  const current = () => store.generation === generation
  const drop = () => {
    if (!current()) return
    const at = store.pending.indexOf(entry)
    if (at !== -1) store.pending.splice(at, 1)
  }
  const settled = store.chain
    .then(() => db.apply(ops))
    .then(
      () => {
        if (current()) {
          for (const [key, value] of ops) {
            if (value === null) store.committed.delete(key)
            else store.committed.set(key, value)
          }
        }
        drop()
        if (current()) {
          for (const listener of [...commitListeners]) {
            try {
              listener(ops)
            } catch (e) {
              console.error("[walletStorage] commit listener failed:", e)
            }
          }
        }
      },
      (e: unknown) => {
        drop()
        throw e
      },
    )
  store.chain = settled.catch(() => {})
  return settled
}

const commitListeners = new Set<(ops: readonly WalletOp[]) => void>()

function background(ops: readonly WalletOp[]): void {
  // Inside a batch the batch's caller hears the outcome.
  if (store.batch) {
    store.batch.ops.push(...intercept(ops))
    return
  }
  const generation = store.generation
  enqueue(ops).catch((e: unknown) => {
    if (store.generation === generation) store.lostWrite ??= e
    console.error("[walletStorage] write failed:", e)
  })
}

export const walletStorage = {
  getItem(key: string): string | null {
    openDb()
    for (let i = store.pending.length - 1; i >= 0; i--) {
      const ops = store.pending[i].ops
      for (let j = ops.length - 1; j >= 0; j--) if (ops[j][0] === key) return ops[j][1]
    }
    return store.committed.get(key) ?? null
  },
  /** Called with each transaction's writes once they are saved. */
  onCommit(listener: (ops: readonly WalletOp[]) => void): () => void {
    commitListeners.add(listener)
    return () => commitListeners.delete(listener)
  },
  /** The saved value, ignoring writes not yet committed. */
  getCommitted(key: string): string | null {
    openDb()
    return store.committed.get(key) ?? null
  },
  setItem(key: string, value: string): void {
    background([[key, value]])
  },
  removeItem(key: string): void {
    background([[key, null]])
  },
  keys(): string[] {
    openDb()
    return [...view()].filter(([, value]) => value !== null).map(([key]) => key)
  },
  commitItem(key: string, value: string): Promise<void> {
    return enqueue([[key, value]])
  },
  commitRemove(key: string): Promise<void> {
    return enqueue([[key, null]])
  },
  /** Several writes as one transaction: all land or none do. */
  commitTransaction(ops: readonly WalletOp[]): Promise<void> {
    return enqueue(ops)
  },
  /**
   * Runs `write` synchronously and commits every write it makes as one transaction; a nested
   * batch joins the outer one and settles with it. Reads inside and after see the writes at once.
   */
  batch(write: () => void): Promise<void> {
    openDb()
    if (store.batch) {
      write()
      return store.batch.settled
    }
    let settle!: { resolve: () => void; reject: (e: unknown) => void }
    const settled = new Promise<void>((resolve, reject) => (settle = { resolve, reject }))
    // A nested caller that never awaits must not surface as an unhandled rejection.
    settled.catch(() => {})
    const entry: Entry = { ops: [], settled }
    store.pending.push(entry)
    store.batch = entry
    try {
      const result = write() as unknown
      if (result instanceof Promise) {
        result.catch(() => {})
        throw new Error(
          "walletStorage.batch takes a synchronous write: writes after an await would fall outside it",
        )
      }
    } catch (e) {
      store.pending.splice(store.pending.indexOf(entry), 1)
      settle.reject(e)
      throw e
    } finally {
      store.batch = undefined
    }
    commitEntry(entry).then(settle.resolve, settle.reject)
    return settled
  },
  /** Resolves once every queued write has committed; rejects if a background write was lost. */
  async flush(): Promise<void> {
    if (!store.db) return
    await drainQueue()
    const lost = store.lostWrite
    if (lost !== undefined) {
      store.lostWrite = undefined
      throw lost
    }
  },
}

/**
 * Moves the rollup's `localStorage` partition into its database once. A `done` marker or the
 * database's imported flag means it already ran: later partition keys come from an older-build
 * page and are dropped, never imported. `pending` is written before the commit so a database
 * recreated before `done` cannot look unimported; a `pending` marker without the flag is taken as
 * "not committed" and imports again.
 */
async function importPartition(db: WalletDb, version: string, imported: boolean): Promise<void> {
  const marker = importMarker(version)
  const entries = partitionEntries(version)
  if (marker === "done" || imported) {
    removePartitionKeys(
      version,
      entries.map(([key]) => key),
    )
    if (marker !== "done") setImportMarker(version, "done")
    return
  }
  if (entries.length > 0 && (await olderBuildHoldsPoolLock(version))) {
    throw new WalletOpenElsewhereError()
  }
  setImportMarker(version, "pending")
  const ops = entries.filter(([key]) => !store.committed.has(key))
  await db.apply(ops, true)
  for (const [key, value] of ops) store.committed.set(key, value)
  removePartitionKeys(
    version,
    entries.map(([key]) => key),
  )
  setImportMarker(version, "done")
}

/**
 * A page holding a kv-store pool lock but no wallet database lock runs a build from before this
 * store, and may still be writing the partition. Pages on this build hold their wallet lock.
 */
async function olderBuildHoldsPoolLock(version: string): Promise<boolean> {
  const locks = (globalThis.navigator as Navigator & { locks?: LockManager }).locks
  if (typeof locks?.query !== "function") return false
  const { held = [] } = await locks.query()
  const own = `${POOL_LOCK_PREFIX}${storePoolDirectory(`${DB_PREFIX}${version}`)}`
  const ownClient = held.find((lock) => lock.name === own)?.clientId
  const newBuild = new Set(
    held
      .filter((lock) => lock.name?.startsWith(WALLET_POOL_LOCK_PREFIX))
      .map((lock) => lock.clientId),
  )
  return held.some(
    (lock) =>
      lock.name?.startsWith(POOL_LOCK_PREFIX) &&
      lock.clientId !== ownClient &&
      !newBuild.has(lock.clientId),
  )
}

/**
 * Removes `keys` from every other rollup's database. Acquires all of them before touching any: a
 * database another tab holds rejects the whole call with nothing removed. A failure after that
 * keeps the removals already committed; a retry finishes the rest.
 */
export async function removeFromOtherDatabases(keys: readonly string[]): Promise<void> {
  if (!walletStoreIsPersistent()) return
  const others = (await store.backend.list()).filter((version) => version !== store.version)
  const opened: WalletDb[] = []
  try {
    for (const version of others) {
      try {
        opened.push(await store.backend.open(version, true))
      } catch (e) {
        if (isWalletOpenElsewhere(e)) throw new OtherTabsOpenError()
        throw e
      }
    }
    const ops = keys.map((key): WalletOp => [key, null])
    for (const db of opened) await db.apply(ops)
  } finally {
    await Promise.all(opened.map((db) => db.close().catch(() => {})))
  }
}

/** Navigates once every queued write has committed. A lost background write is reported, not fatal. */
export async function leavePage(url: string, replace = false): Promise<void> {
  await flushForExit()
  if (replace) location.replace(url)
  else location.assign(url)
}

export async function reloadPage(): Promise<void> {
  await flushForExit()
  location.reload()
}

/**
 * A database that stops answering must not trap the user on the page: an exit gives up once no
 * write has been saved for this long. A queue that keeps saving is waited out however long it is.
 */
const EXIT_STALL_MS = 5_000

async function flushForExit(): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  let stall!: () => void
  const stalled = new Promise<never>((_, reject) => {
    stall = () => reject(new Error(`no write saved for ${EXIT_STALL_MS}ms`))
  })
  const arm = () => {
    clearTimeout(timer)
    timer = setTimeout(stall, EXIT_STALL_MS)
  }
  const off = walletStorage.onCommit(arm)
  arm()
  try {
    await Promise.race([walletStorage.flush(), stalled])
  } catch (e) {
    console.error("[walletStorage] leaving with a lost write:", e)
  } finally {
    clearTimeout(timer)
    off()
  }
}

/**
 * Browser-test access, compiled into the e2e build (`VITE_E2E_WALLET_HOOK`) and UI capture only.
 * Playwright reads and seeds wallet state through `window.__zkmWalletStorage`, whose `drop()` deletes
 * this rollup's database and import marker so the next load boots as a first upgrade, and whose
 * `*Other` methods reach another rollup's database; a pre-boot
 * `window.__zkmWalletSeed` lands before any read, and `window.__zkmWalletWrite` may replace a value
 * as it is written (return `undefined` to keep it).
 */
type TestWindow = {
  __zkmWalletStorage?: {
    ready: Promise<void>
    keys(): string[]
    read(key: string): string | null
    write(key: string, value: string): Promise<void>
    remove(key: string): Promise<void>
    flush(): Promise<void>
    drop(): Promise<void>
    /** Another rollup's database: write entries into it, read it back, or hold it open. */
    seedOther(version: string, entries: Record<string, string>): Promise<void>
    readOther(version: string): Promise<Record<string, string>>
    holdOther(version: string): Promise<void>
    releaseOther(version: string): Promise<void>
  }
  __zkmWalletSeed?: Record<string, string | null>
  __zkmWalletWrite?: (key: string, value: string | null) => string | null | undefined
}

const testWindow = (): TestWindow | undefined =>
  typeof window === "undefined" ? undefined : (window as unknown as TestWindow)

const testHook =
  import.meta.env.VITE_E2E_WALLET_HOOK === "true" || import.meta.env.MODE === "ui-capture"
    ? installTestHook()
    : undefined

const held = new Map<string, WalletDb>()

async function withOther<T>(version: string, use: (db: WalletDb) => Promise<T>): Promise<T> {
  const db = await store.backend.open(version, true)
  try {
    return await use(db)
  } finally {
    await db.close()
  }
}

function installTestHook(): { opened(): void } | undefined {
  const target = testWindow()
  if (!target) return undefined
  let opened!: () => void
  const ready = new Promise<void>((resolve) => (opened = resolve))
  target.__zkmWalletStorage = {
    ready,
    keys: () => walletStorage.keys(),
    read: (key) => walletStorage.getItem(key),
    write: (key, value) => walletStorage.commitItem(key, value),
    remove: (key) => walletStorage.commitRemove(key),
    flush: () => walletStorage.flush(),
    drop: async () => {
      const version = store.version
      if (!version) return
      await closeWalletStore()
      await deleteStore(`${DB_PREFIX}${version}`)
      clearImportMarker(version)
    },
    seedOther: (version, entries) => withOther(version, (db) => db.apply(Object.entries(entries))),
    readOther: (version) =>
      withOther(version, async (db) => Object.fromEntries((await db.load()).state)),
    holdOther: async (version) => {
      held.set(version, await store.backend.open(version, true))
    },
    releaseOther: async (version) => {
      await held.get(version)?.close()
      held.delete(version)
    },
  }
  return { opened: () => opened() }
}

function intercept(ops: readonly WalletOp[]): WalletOp[] {
  const replace = testHook ? testWindow()?.__zkmWalletWrite : undefined
  if (!replace) return [...ops]
  return ops.map(([key, value]) => {
    const next = replace(key, value)
    return next === undefined ? [key, value] : [key, next]
  })
}

async function applyTestSeed(): Promise<void> {
  const seed = testHook ? testWindow()?.__zkmWalletSeed : undefined
  if (!seed) return
  await enqueue(Object.entries(seed))
}

export function __setWalletDbBackendForTests(backend: WalletDbBackend | undefined): void {
  store.backend = backend ?? opfsBackend
}
