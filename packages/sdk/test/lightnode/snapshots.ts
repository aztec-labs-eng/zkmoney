// One test setup built per run and restored by every file that asks for the same setup. The first file to ask
// builds it live and snapshots the world (L1, the light node's stores, its PXE's store) with a recipe of what the
// setup returned; the others wait for that snapshot and restore it instead of rebuilding.
import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { cp, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { Buffer32 } from "@aztec-labs/foundation/buffer"
import { EncryptionPublicKey } from "@oxide/oxide-lib/encryption.js"

/** The world a light-node file runs against, as test/lightnode/setup.ts holds it. */
export interface LightWorld {
  snapshot(dir: string): Promise<void>
  restore(dir: string): Promise<void>
}

export const lightWorld = () => (globalThis as { __lightWorld?: LightWorld }).__lightWorld

/** The run's directory from snapshot-dir.ts, or the caller's LN_SNAPSHOT_DIR to keep snapshots across runs. */
const root = () =>
  process.env.LN_SNAPSHOT_DIR ?? join(tmpdir(), `obsidion-lightnode-${process.ppid}`)

// ---- recipes: JSON that keeps the field, address and buffer types setups return ----

const revivers: Record<string, (v: string) => unknown> = {
  bigint: (v) => BigInt(v),
  Buffer: (v) => Buffer.from(v, "hex"),
  Uint8Array: (v) => new Uint8Array(Buffer.from(v, "hex")),
  Fr: (v) => Fr.fromString(v),
  AztecAddress: (v) => AztecAddress.fromStringUnsafe(v),
  EthAddress: (v) => EthAddress.fromString(v),
  Buffer32: (v) => Buffer32.fromString(v),
  EncryptionPublicKey: (v) => EncryptionPublicKey.fromString(v),
}

export function encode(value: unknown): string {
  const unknown = new Set<string>()
  const json = JSON.stringify(value, function (this: Record<string, unknown>, key, encoded) {
    const raw = this[key]
    if (typeof raw === "bigint") return { __t: "bigint", v: raw.toString() }
    if (Buffer.isBuffer(raw)) return { __t: "Buffer", v: raw.toString("hex") }
    if (raw instanceof Uint8Array) return { __t: "Uint8Array", v: Buffer.from(raw).toString("hex") }
    const name = (raw as { constructor?: { name?: string } } | null)?.constructor?.name
    if (name && name in revivers) return { __t: name, v: String(raw) }
    if (raw && typeof raw === "object" && name && name !== "Object" && name !== "Array")
      unknown.add(name)
    return encoded
  })
  if (unknown.size) throw new Error(`snapshot recipe: no encoding for ${[...unknown].join(", ")}`)
  return json
}

export function decode<T>(json: string): T {
  return JSON.parse(json, (_key, value) =>
    value && typeof value === "object" && typeof value.__t === "string" && value.__t in revivers
      ? revivers[value.__t]!(value.v)
      : value,
  )
}

export const snapshotKey = (value: unknown) =>
  createHash("sha256").update(encode(value)).digest("hex").slice(0, 16)

// ---- the memo ----

const STALE_LOCK_MS = 10 * 60 * 1000

/**
 * `build`'s result for this file, after snapshotting the world it leaves under `key`; or, when another file already
 * did, that snapshot restored and `restore` run over its recipe. `pxeDirectory` is where this file's PXE keeps its
 * store, which the snapshot carries.
 */
export async function memoSetup<R, Recipe>(args: {
  key: string
  pxeDirectory: () => Promise<string>
  build: () => Promise<{ result: R; recipe: Recipe }>
  restore: (recipe: Recipe) => Promise<R>
}): Promise<R> {
  const world = lightWorld()
  if (!world) throw new Error("memoSetup needs the light node's world (test/lightnode/setup.ts)")
  await mkdir(root(), { recursive: true })
  const dir = join(root(), args.key)
  const ready = join(dir, "recipe.json")
  const lock = `${dir}.lock`
  for (;;) {
    if (existsSync(ready)) {
      await world.restore(dir)
      const pxe = await args.pxeDirectory()
      await rm(pxe, { recursive: true, force: true })
      await cp(join(dir, "pxe"), pxe, { recursive: true })
      return args.restore(decode<Recipe>(await readFile(ready, "utf8")))
    }
    try {
      await mkdir(lock)
    } catch {
      const held = await stat(lock).catch((err: NodeJS.ErrnoException) => {
        // Released between the mkdir and the stat.
        if (err.code === "ENOENT") return undefined
        throw err
      })
      if (held && Date.now() - held.mtimeMs > STALE_LOCK_MS)
        await rm(lock, { recursive: true, force: true })
      await new Promise((resolve) => setTimeout(resolve, 200))
      continue
    }
    try {
      const { result, recipe } = await args.build()
      const tmp = `${dir}.tmp-${process.pid}`
      await world.snapshot(tmp)
      await cp(await args.pxeDirectory(), join(tmp, "pxe"), {
        recursive: true,
        filter: (src) => !src.endsWith("lock.mdb"),
      })
      await writeFile(join(tmp, "recipe.json"), encode(recipe))
      await rename(tmp, dir)
      return result
    } finally {
      await rm(lock, { recursive: true, force: true })
    }
  }
}
