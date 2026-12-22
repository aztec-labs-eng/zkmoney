import { WalletError, bestEffort } from "@obsidion/core/errors"
import { within } from "@obsidion/front-core"
import { noEventWait } from "../noEventWait"

export type Leftover = {
  kind: "files" | "databases" | "localStorage" | "sessionStorage"
  item: string
  reason: "busy" | "pending" | "unavailable"
}

type Outcome = "cleared" | Leftover["reason"]

export interface ClearSiteDataDeps {
  opfsRoot(): Promise<FileSystemDirectoryHandle>
  loadPools(): Promise<{ prefix: string; deletePoolDirectory(dir: string): Promise<void> }>
  indexedDB(): IDBFactory
  localStorage(): Storage
  sessionStorage(): Storage
}

const browserDeps: ClearSiteDataDeps = {
  opfsRoot: () => navigator.storage.getDirectory(),
  loadPools: async () => {
    const { OPFS_POOL_DIR_PREFIX, deletePoolDirectory } = await import(
      "@aztec-labs/kv-store/sqlite-opfs"
    )
    return { prefix: OPFS_POOL_DIR_PREFIX, deletePoolDirectory }
  },
  indexedDB: () => indexedDB,
  localStorage: () => localStorage,
  sessionStorage: () => sessionStorage,
}

const TRANSIENT: ReadonlySet<string> = new Set([
  "SqlitePoolBusyError",
  "NoModificationAllowedError",
  "InvalidModificationError",
])
const RETRIES = 8
const RETRY_MS = 250
export const DB_DELETE_DEADLINE_MS = 3_000
export const FILES_DEADLINE_MS = 15_000

const errorName = (e: unknown) => (e as { name?: unknown } | null)?.name
const timedOut = (e: unknown) => e instanceof WalletError && e.code === "timeout"

async function withRetry(remove: () => Promise<void>, stop: AbortSignal): Promise<Outcome> {
  for (let attempt = 0; ; attempt++) {
    if (stop.aborted) return "busy"
    try {
      await remove()
      return "cleared"
    } catch (e) {
      if (errorName(e) === "NotFoundError") return "cleared"
      if (!TRANSIENT.has(String(errorName(e)))) return "unavailable"
      if (attempt >= RETRIES) return "busy"
      await noEventWait(RETRY_MS, stop)
    }
  }
}

async function deleteDatabase(idb: IDBFactory, name: string): Promise<Outcome> {
  let request: IDBOpenDBRequest | undefined
  const deleted = new Promise<Outcome>((resolve) => {
    request = idb.deleteDatabase(name)
    request.onsuccess = () => resolve("cleared")
    request.onerror = () => resolve("unavailable")
  })
  try {
    return await within(deleted, `deleting ${name}`, { ms: DB_DELETE_DEADLINE_MS })
  } catch (e) {
    return timedOut(e) ? "pending" : "unavailable"
  } finally {
    if (request) request.onsuccess = request.onerror = null
  }
}

async function clearOpfs(
  deps: ClearSiteDataDeps,
  left: Leftover[],
  stop: AbortSignal,
): Promise<void> {
  const root = await deps.opfsRoot()
  const pools = await bestEffort("unknown", deps.loadPools())
  const entries: [string, FileSystemHandleKind][] = []
  for await (const [name, handle] of root.entries()) entries.push([name, handle.kind])
  for (const [name, kind] of entries) {
    if (stop.aborted) return
    if (!pools && kind === "directory") {
      left.push({ kind: "files", item: name, reason: "unavailable" })
      continue
    }
    const outcome = await withRetry(
      () =>
        pools && name.startsWith(pools.prefix)
          ? pools.deletePoolDirectory(name)
          : root.removeEntry(name, { recursive: true }),
      stop,
    )
    if (outcome !== "cleared") left.push({ kind: "files", item: name, reason: outcome })
  }
}

async function clearIndexedDb(deps: ClearSiteDataDeps, left: Leftover[]): Promise<void> {
  const idb = deps.indexedDB()
  for (const { name } of await idb.databases()) {
    if (name === undefined) continue
    const outcome = await deleteDatabase(idb, name)
    if (outcome !== "cleared") left.push({ kind: "databases", item: name, reason: outcome })
  }
}

export async function clearSiteData(deps: ClearSiteDataDeps = browserDeps): Promise<Leftover[]> {
  const left: Leftover[] = []
  const files: Leftover[] = []
  const stop = new AbortController()
  try {
    await within(clearOpfs(deps, files, stop.signal), "clearing files", { ms: FILES_DEADLINE_MS })
  } catch (e) {
    if (timedOut(e)) stop.abort()
    files.push({ kind: "files", item: "*", reason: timedOut(e) ? "busy" : "unavailable" })
  }
  left.push(...files)
  try {
    await clearIndexedDb(deps, left)
  } catch {
    left.push({ kind: "databases", item: "*", reason: "unavailable" })
  }
  for (const [kind, storage] of [
    ["localStorage", deps.localStorage],
    ["sessionStorage", deps.sessionStorage],
  ] as const) {
    try {
      storage().clear()
    } catch {
      left.push({ kind, item: "*", reason: "unavailable" })
    }
  }
  return left
}
