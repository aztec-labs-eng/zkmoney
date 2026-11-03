/** A `DatabaseBackend` kept in one JSON file, so each `positions` command sees the last one's writes. */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { memoryBackend } from "@obsidion/front-core/positions"
import type { DatabaseBackend } from "@obsidion/front-core/positions"

export function fileBackend(path: string): DatabaseBackend {
  const saved = existsSync(path)
    ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, string>)
    : {}
  const memory = memoryBackend(new Map(Object.entries(saved)))
  return {
    get: (key) => memory.get(key),
    getMany: (keys) => memory.getMany(keys),
    range: (prefix, opts) => memory.range(prefix, opts),
    async apply(ops) {
      await memory.apply(ops)
      mkdirSync(dirname(path), { recursive: true })
      const staged = `${path}.tmp`
      writeFileSync(staged, JSON.stringify(Object.fromEntries(memory.entries)))
      renameSync(staged, path)
    },
  }
}
