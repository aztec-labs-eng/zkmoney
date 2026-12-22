import { NoRetryError, makeBackoff, retry } from "@aztec-labs/foundation/retry"
import { WalletError, bestEffort, bestEffortSync } from "@obsidion/core/errors"
import type { Database, DatabaseBackend, RangeOptions } from "@obsidion/front-core"
import { listWalletDatabases, openWalletDatabase } from "@obsidion/front-core/opfs"
import { isStoreKey } from "./storageKeys"

export type WalletOp = readonly [key: string, value: string | null]

export interface WalletDb extends DatabaseBackend {
  readonly persistent: boolean
  load(): Promise<{ state: Map<string, string> }>
  close(): Promise<void>
}

export interface WalletDbBackend {
  open(version: string, persistent: boolean): Promise<WalletDb>
  list(): Promise<string[]>
}

const opfsDatabases: WalletDbBackend = {
  async open(version, persistent) {
    const { state, ...db } = await openWalletDatabase(version, persistent)
    return {
      persistent,
      async load() {
        const entries = new Map<string, string>()
        for await (const [key, value] of state.entriesAsync()) entries.set(key, value)
        return { state: entries }
      },
      ...db,
    }
  },
  list: listWalletDatabases,
}

export function isWalletOpenElsewhere(e: unknown): boolean {
  return e instanceof Error && e.name === "SqlitePoolBusyError"
}

type Entry = {
  ops: WalletOp[]
  settled: Promise<void>
  read?: (db: WalletDb) => Promise<WalletOp[]>
}

type StoreState = {
  backend: WalletDbBackend
  db?: WalletDb
  version?: string
  opening?: Promise<void>
  openingTarget?: string
  lifecycle: Promise<unknown>
  lifecycleBusy: number
  generation: number
  committed: Map<string, string>
  pending: Entry[]
  chain: Promise<unknown>
  lostWrite?: unknown
  batch?: Entry
}

const STORE_STATE = Symbol.for("zk.money/wallet-store")
// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
const store: StoreState = ((globalThis as { [STORE_STATE]?: StoreState })[STORE_STATE] ??= {
  backend: opfsDatabases,
  generation: 0,
  lifecycle: Promise.resolve(),
  lifecycleBusy: 0,
  // eslint-disable-next-line no-restricted-syntax -- ZKM-1625
  committed: new Map(),
  pending: [],
  chain: Promise.resolve(),
})

const bootOrderError = () =>
  new Error(
    "wallet storage used while the wallet store is closed — it opens once this tab is the active " +
      "tab, and closes when another tab takes over.",
  )

export async function walletDatabasesExist(): Promise<boolean> {
  return (await store.backend.list()).length > 0
}

function openDb(): WalletDb {
  if (!store.db) throw bootOrderError()
  return store.db
}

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

function inLifecycle(task: () => Promise<void>): Promise<void> {
  store.lifecycleBusy++
  const run = store.lifecycle.then(task).finally(() => store.lifecycleBusy--)
  store.lifecycle = Promise.allSettled([run])
  return run
}

const OPEN_BACKOFF_S = [1, 1, 2]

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
    store.committed = legacyKeys((await db.load()).state)
    store.db = db
    store.version = version
    await applyTestSeed()
    testHook?.opened()
  } catch (e) {
    if (store.db === db) resetState()
    await bestEffort("storage.unavailable", db.close())
    throw e
  }
}

export function closeWalletStore(): Promise<void> {
  store.opening = undefined
  store.openingTarget = undefined
  return inLifecycle(closeNow)
}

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
  for (const { ops } of store.pending) {
    for (const [key, value] of ops) if (!isStoreKey(key)) merged.set(key, value)
  }
  return merged
}

function legacyKeys(state: Map<string, string>): Map<string, string> {
  for (const key of state.keys()) if (isStoreKey(key)) state.delete(key)
  return state
}

function enqueue(ops: readonly WalletOp[]): Promise<void> {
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
    .then(async () => {
      if (entry.read) ops.push(...(await entry.read(db)))
      return db.apply(ops)
    })
    .then(
      () => {
        if (current()) {
          for (const [key, value] of ops) {
            if (isStoreKey(key)) continue
            if (value === null) store.committed.delete(key)
            else store.committed.set(key, value)
          }
        }
        drop()
        if (current()) {
          for (const listener of [...commitListeners])
            bestEffortSync("invariant", () => listener(ops), undefined)
        }
      },
      (e: unknown) => {
        drop()
        throw e
      },
    )
  store.chain = Promise.allSettled([settled])
  return settled
}

// eslint-disable-next-line no-restricted-syntax, local/listener-set -- ZKM-1625
const commitListeners = new Set<(ops: readonly WalletOp[]) => void>()

function background(ops: readonly WalletOp[]): void {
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
    if (isStoreKey(key)) return null
    for (let i = store.pending.length - 1; i >= 0; i--) {
      const ops = store.pending[i].ops
      for (let j = ops.length - 1; j >= 0; j--) if (ops[j][0] === key) return ops[j][1]
    }
    return store.committed.get(key) ?? null
  },
  onCommit(listener: (ops: readonly WalletOp[]) => void): () => void {
    commitListeners.add(listener)
    return () => commitListeners.delete(listener)
  },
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
  commitTransaction(ops: readonly WalletOp[]): Promise<void> {
    return enqueue(ops)
  },
  commitRemoveUnder(prefix: string): Promise<void> {
    if (store.batch) {
      throw new WalletError("invariant", "walletStorage.commitRemoveUnder runs outside a batch")
    }
    const shown: WalletOp[] = this.keys()
      .filter((key) => key.startsWith(prefix))
      .map((key) => [key, null])
    const entry: Entry = {
      ops: intercept(shown),
      settled: Promise.resolve(),
      read: async (db) => (await db.range(prefix)).map(([key]): WalletOp => [key, null]),
    }
    store.pending.push(entry)
    return commitEntry(entry)
  },
  async rangeQueued(prefix: string, opts?: RangeOptions): Promise<[string, string][]> {
    const db = openDb()
    await store.chain
    return db.range(prefix, opts)
  },
  batch(write: () => void): Promise<void> {
    openDb()
    if (store.batch) {
      write()
      return store.batch.settled
    }
    let settle!: { resolve: () => void; reject: (e: unknown) => void }
    const settled = new Promise<void>((resolve, reject) => (settle = { resolve, reject }))
    void bestEffort("unknown", settled)
    const entry: Entry = { ops: [], settled }
    store.pending.push(entry)
    store.batch = entry
    try {
      const result = write() as unknown
      if (result instanceof Promise) {
        void bestEffort("storage.unavailable", result)
        throw new WalletError(
          "invariant",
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

export const opfsBackend: DatabaseBackend = {
  get: async (key) => openDb().get(key),
  getMany: async (keys) => openDb().getMany(keys),
  range: async (prefix, opts) => openDb().range(prefix, opts),
  apply: async (ops) => enqueue(ops),
  durable: walletStoreIsPersistent,
}

// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
const otherReads = new Map<string, Promise<string[]>>()
// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
let otherWork: Promise<unknown> = Promise.resolve()

function onOtherDatabases<T>(work: () => Promise<T>): Promise<T> {
  const run = otherWork.then(work, work)
  otherWork = Promise.allSettled([run])
  return run
}

export function removeFromOtherDatabases(keys: readonly string[]): Promise<void> {
  return onOtherDatabases(async () => {
    if (!walletStoreIsPersistent()) return
    const others = (await store.backend.list()).filter((version) => version !== store.version)
    const opened: WalletDb[] = []
    try {
      for (const version of others) opened.push(await store.backend.open(version, true))
      const ops = keys.map((key): WalletOp => [key, null])
      for (const db of opened) await db.apply(ops)
    } finally {
      await Promise.all(opened.map((db) => bestEffort("storage.unavailable", db.close())))
    }
  })
}

export function readFromOtherDatabases(
  key: string,
  opts: { strict?: boolean } = {},
): Promise<string[]> {
  const strict = !!opts.strict
  const id = `${store.generation}:${strict}:${key}`
  let read = otherReads.get(id)
  if (!read) {
    read = onOtherDatabases(() => readOtherDatabases(key, strict)).finally(() =>
      otherReads.delete(id),
    )
    otherReads.set(id, read)
  }
  return read
}

async function readOtherDatabases(key: string, strict: boolean): Promise<string[]> {
  return (await readKeysFromOthers([key], strict)).map((entries) => entries.get(key)!)
}

export function readEntriesFromOtherDatabases(
  keys: readonly string[],
): Promise<Array<Map<string, string>>> {
  return onOtherDatabases(() => readKeysFromOthers(keys, false))
}

async function readKeysFromOthers(
  keys: readonly string[],
  strict: boolean,
): Promise<Array<Map<string, string>>> {
  const found = await visitOtherDatabases(
    async (_, db) => {
      const entries = new Map<string, string>()
      for (const key of keys) {
        const value = await db.get(key)
        if (value !== undefined) entries.set(key, value)
      }
      return entries
    },
    { strict },
  )
  return found.filter((entries) => entries.size > 0)
}

export interface OtherDatabase {
  version: string
  state: ReadonlyMap<string, string>
}

export function loadFromOtherDatabases<T>(
  read: (db: OtherDatabase) => T,
  opts: { strict?: boolean } = {},
): Promise<T[]> {
  return onOtherDatabases(() =>
    visitOtherDatabases(
      async (version, db) => read({ version, state: (await db.load()).state }),
      opts,
    ),
  )
}

async function visitOtherDatabases<T>(
  visit: (version: string, db: WalletDb) => Promise<T>,
  opts: { strict?: boolean } = {},
): Promise<T[]> {
  if (!walletStoreIsPersistent()) return []
  const others = (await store.backend.list()).filter((version) => version !== store.version)
  const results: T[] = []
  for (const version of others) {
    const visited = store.backend.open(version, true).then(async (db) => {
      try {
        return { result: await visit(version, db) }
      } finally {
        await bestEffort("storage.unavailable", db.close())
      }
    })
    if (opts.strict) {
      results.push((await visited).result)
      continue
    }
    const read = await bestEffort(
      "storage.unavailable",
      visited.catch((error: unknown) => {
        if (isWalletOpenElsewhere(error)) return undefined
        throw new WalletError("storage.unavailable", `wallet_${version}`, { cause: error })
      }),
    )
    if (read) results.push(read.result)
  }
  return results
}

type TestWindow = {
  __zkmWalletStorage?: {
    ready: Promise<void>
    keys(): Promise<string[]>
    read(key: string): Promise<string | null>
    write(key: string, value: string): Promise<void>
    remove(key: string): Promise<void>
    flush(): Promise<void>
    seedOther(version: string, entries: Record<string, string>): Promise<void>
    readOther(version: string): Promise<Record<string, string>>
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

async function withOther<T>(version: string, run: (db: WalletDb) => Promise<T>): Promise<T> {
  const db = await store.backend.open(version, true)
  try {
    return await run(db)
  } finally {
    await db.close()
  }
}

// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
let testDatabase: Database | undefined

export function bindTestDatabase(database: Database): void {
  if (testHook) testDatabase = database
}

function installTestHook(): { opened(): void } | undefined {
  const target = testWindow()
  if (!target) return undefined
  let opened!: () => void
  const ready = new Promise<void>((resolve) => (opened = resolve))
  const commit = (key: string, value: string | null) =>
    testDatabase
      ? testDatabase.write(async (w) => (value === null ? w.remove(key) : w.put(key, value)))
      : value === null
      ? walletStorage.commitRemove(key)
      : walletStorage.commitItem(key, value)
  target.__zkmWalletStorage = {
    ready,
    keys: async () => (await walletStorage.rangeQueued("")).map(([key]) => key),
    read: async (key) =>
      isStoreKey(key)
        ? (await walletStorage.rangeQueued(key)).find(([at]) => at === key)?.[1] ?? null
        : walletStorage.getItem(key),
    write: (key, value) => commit(key, value),
    remove: (key) => commit(key, null),
    flush: () => walletStorage.flush(),
    seedOther: (version, entries) =>
      onOtherDatabases(() => withOther(version, (db) => db.apply(Object.entries(entries)))),
    readOther: (version) =>
      onOtherDatabases(() =>
        withOther(version, async (db) => Object.fromEntries((await db.load()).state)),
      ),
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

// eslint-disable-next-line local/test-export -- ZKM-1625
export function __setWalletDbBackendForTests(backend: WalletDbBackend | undefined): void {
  store.backend = backend ?? opfsDatabases
}
