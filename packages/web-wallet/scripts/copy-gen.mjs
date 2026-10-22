#!/usr/bin/env node
// Emits `Foo.copy.ts` (`as const`) beside every `src/**/Foo.copy.json`, so components import typed copy and
// `fmt` can check each string's {placeholders}. The JSON is what people edit. `--check` fails on a stale or missing
// file without writing, and on a generated file whose JSON is gone.
import { existsSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs"
import { join, relative } from "node:path"

const ROOT = join(import.meta.dirname, "..")
const SRC = join(ROOT, "src")
const check = process.argv.includes("--check")

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? walk(path) : [path]
  })
}

function generate(jsonPath) {
  const name = relative(SRC, jsonPath)
  const copy = JSON.parse(readFileSync(jsonPath, "utf8"))
  return `// Generated from ${name.split("/").pop()} by scripts/copy-gen.mjs. Edit the JSON.\nexport default ${JSON.stringify(copy)} as const\n`
}

const files = walk(SRC)
const stale = []
for (const json of files.filter((path) => path.endsWith(".copy.json"))) {
  const ts = json.replace(/\.json$/, ".ts")
  const text = generate(json)
  if (existsSync(ts) && readFileSync(ts, "utf8") === text) continue
  if (check) stale.push(relative(ROOT, ts))
  else writeFileSync(ts, text)
}
for (const ts of files.filter((path) => path.endsWith(".copy.ts"))) {
  if (existsSync(ts.replace(/\.ts$/, ".json"))) continue
  if (check) stale.push(relative(ROOT, ts))
  else unlinkSync(ts)
}
if (stale.length) {
  console.error(`Stale generated copy, run \`pnpm copy\`:\n  ${stale.join("\n  ")}`)
  process.exit(1)
}
