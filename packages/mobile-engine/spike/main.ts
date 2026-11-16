// MOB-5 spike: does Aztec's sqlite-opfs store encrypt at rest in this bundle, and what does a
// wrong, missing or new key do to an existing store? Not shipped.
import { createLogger } from "@aztec-labs/foundation/log"
import { AztecSQLiteOPFSStore, SqliteEncryptionError, listStores, deleteStore } from "@aztec-labs/kv-store/sqlite-opfs"

const log = createLogger("spike")
const MARKER = "zkm-plaintext-marker-0123456789"
const N = Number(new URLSearchParams(location.search).get("n") ?? 2000)
const keyOf = (byte: number) => new Uint8Array(32).fill(byte)

async function scanOpfs() {
  const root = await navigator.storage.getDirectory()
  const files: { path: string; size: number; marker: boolean; error?: string }[] = []
  const walk = async (dir: FileSystemDirectoryHandle, path: string) => {
    // @ts-expect-error entries() is in the File System Access spec
    for await (const [name, handle] of dir.entries()) {
      const at = path + "/" + name
      if (handle.kind === "directory") { await walk(handle, at); continue }
      try {
        const bytes = new Uint8Array(await (await handle.getFile()).arrayBuffer())
        const text = new TextDecoder("latin1").decode(bytes)
        files.push({ path: at, size: bytes.length, marker: text.includes(MARKER) })
      } catch (e) {
        files.push({ path: at, size: -1, marker: false, error: String(e) })
      }
    }
  }
  await walk(root, "")
  return files
}

async function fill(store: AztecSQLiteOPFSStore) {
  const map = store.openMap<string, string>("bench")
  const t0 = performance.now()
  await store.transactionAsync(async () => {
    for (let i = 0; i < N; i++) await map.set("k" + i, MARKER + i + "x".repeat(200))
  })
  const t1 = performance.now()
  let count = 0
  for await (const _ of map.entriesAsync()) count++
  return { writeMs: Math.round(t1 - t0), readMs: Math.round(performance.now() - t1), count }
}

async function count(store: AztecSQLiteOPFSStore) {
  let n = 0
  for await (const _ of store.openMap<string, string>("bench").entriesAsync()) n++
  return n
}

async function attempt(what: string, run: () => Promise<unknown>) {
  try {
    return { what, ok: true, value: await run() }
  } catch (e) {
    return {
      what,
      ok: false,
      error: e instanceof SqliteEncryptionError ? "SqliteEncryptionError:" + e.code : (e as Error)?.name + ": " + String((e as Error)?.message ?? e),
    }
  }
}

let step = "start"
async function run() {
  const out: Record<string, unknown> = { ua: navigator.userAgent, crossOriginIsolated, n: N }
  ;(window as any).__out = out
  out.features = {
    getDirectory: typeof navigator.storage?.getDirectory,
    locks: typeof navigator.locks?.request,
    sab: typeof SharedArrayBuffer,
    // @ts-expect-error not in every lib
    sah: typeof FileSystemFileHandle !== "undefined" && typeof FileSystemFileHandle.prototype.createSyncAccessHandle,
  }
  step = "clean"
  for (const name of await listStores()) await deleteStore(name)
  const root = await navigator.storage.getDirectory()
  // @ts-expect-error keys() is in the File System Access spec
  for await (const name of root.keys()) await root.removeEntry(name, { recursive: true })

  step = "open plain"
  const plain = await AztecSQLiteOPFSStore.open(log, "plain_db", false, ".aztec-kv-plain")
  step = "fill plain"
  out.plain = await fill(plain)
  await plain.close()

  step = "open enc"
  const enc = await AztecSQLiteOPFSStore.open(log, "enc_db", false, ".aztec-kv-enc", keyOf(7))
  out.encrypted = await fill(enc)
  await enc.close()

  step = "scan"
  out.files = await scanOpfs()
  step = "reopen"

  out.reopen = [
    await attempt("encrypted, same key", async () => {
      const s = await AztecSQLiteOPFSStore.open(log, "enc_db", false, ".aztec-kv-enc", keyOf(7))
      try { return await count(s) } finally { await s.close() }
    }),
    await attempt("encrypted, wrong key", async () => {
      const s = await AztecSQLiteOPFSStore.open(log, "enc_db", false, ".aztec-kv-enc", keyOf(9))
      try { return await count(s) } finally { await s.close() }
    }),
    await attempt("encrypted, no key", async () => {
      const s = await AztecSQLiteOPFSStore.open(log, "enc_db", false, ".aztec-kv-enc")
      try { return await count(s) } finally { await s.close() }
    }),
    await attempt("plaintext store opened with a key", async () => {
      const s = await AztecSQLiteOPFSStore.open(log, "plain_db", false, ".aztec-kv-plain", keyOf(7))
      try { return await count(s) } finally { await s.close() }
    }),
    await attempt("delete the encrypted store after a failed open", async () => {
      await deleteStore((await listStores()).find((n) => n.includes("enc"))!)
      return await listStores()
    }),
    await attempt("fresh encrypted store in the deleted one's place", async () => {
      const s = await AztecSQLiteOPFSStore.open(log, "enc_db", false, ".aztec-kv-enc", keyOf(11))
      try { return await count(s) } finally { await s.close() }
    }),
  ]
  return out
}

run().then(
  (out) => { (window as any).__spike = out; document.getElementById("out")!.textContent = JSON.stringify(out, null, 2) },
  (e) => { (window as any).__spike = { fatal: { step, name: e?.name, message: e?.message, str: String(e), stack: e?.stack, cause: String(e?.cause ?? "") }, partial: (window as any).__out }; document.getElementById("out")!.textContent = String(e?.stack ?? e) },
)
