#!/usr/bin/env node
// Lists the wallet's legacy stores at a revision: the files that own persisted state through a
// legacy channel (scan in storeMap.mjs). Usage: node scripts/store-map.mjs [rev] [--json]
// The rev defaults to HEAD; uncommitted changes are not read.
import { storeMap } from "./storeMap.mjs"

const json = process.argv.includes("--json")
const rev = process.argv.slice(2).find((arg) => !arg.startsWith("--")) ?? "HEAD"
const stores = storeMap(rev)

const kinds = new Map()
for (const channels of stores.values())
  for (const kind of new Set(channels.map((c) => c.split(":")[0])))
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1)
const byKind = Object.fromEntries([...kinds].sort(([a], [b]) => a.localeCompare(b)))
const files = [...stores].sort(([a], [b]) => a.localeCompare(b))

if (json) {
  const out = { rev, count: stores.size, channels: byKind, files: Object.fromEntries(files) }
  console.log(JSON.stringify(out, null, 2))
} else {
  console.log(`store-map ${rev}: ${stores.size} legacy stores`)
  const counts = Object.entries(byKind).map(([kind, n]) => `${kind} ${n}`)
  console.log(`files per channel: ${counts.join(", ")}`)
  for (const [file, channels] of files) console.log(`${file} ${channels.join(" ")}`)
}
