/** A `DatabaseBackend` kept in one JSON file, so each command reads what the last one wrote. */
import { existsSync, readFileSync } from "node:fs"
import { WalletError } from "@obsidion/core/errors"
import { selectRange, type DatabaseBackend } from "@obsidion/front-core/headless"
import { atomicWrite } from "../lib/atomicWrite.js"

function load(path: string): Map<string, string> {
  if (!existsSync(path)) return new Map()
  try {
    return new Map(Object.entries(JSON.parse(readFileSync(path, "utf8")) as Record<string, string>))
  } catch (cause) {
    throw new WalletError("config.invalid", `${path} is not a saved database`, { cause })
  }
}

export function fileBackend(path: string, save = atomicWrite): DatabaseBackend {
  let entries = load(path)
  return {
    get: async (key) => entries.get(key),
    getMany: async (keys) => keys.map((key) => entries.get(key)),
    range: async (prefix, opts) => selectRange(entries, prefix, opts),
    async apply(ops) {
      const next = new Map(entries)
      for (const [key, value] of ops) {
        if (value === null) next.delete(key)
        else next.set(key, value)
      }
      // The file takes the writes first: a failed save leaves the reads as they were.
      save(path, JSON.stringify(Object.fromEntries(next)))
      entries = next
    },
  }
}
