#!/usr/bin/env node
// Builds the plugin's browser entry and reports what a Kohaku host downloads, by kind. The prover's
// CRS is not in the bundle: bb.js downloads it on the first proof.
import { execFileSync } from "node:child_process"
import { readFileSync, readdirSync, statSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { gzipSync } from "node:zlib"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const out = process.env.BUNDLE_OUT ?? path.join(root, "bundle", "dist")
execFileSync("pnpm", ["exec", "vite", "build", "--config", "bundle/vite.config.ts"], {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, BUNDLE_OUT: out, NODE_OPTIONS: "--max-old-space-size=8192" },
})

const manifest = JSON.parse(readFileSync(path.join(out, ".vite", "manifest.json"), "utf8"))
const entry = Object.values(manifest).find((chunk) => chunk.isEntry)
const initial = new Set()
const walk = (key) => {
  const chunk = manifest[key]
  if (!chunk || initial.has(chunk.file)) return
  initial.add(chunk.file)
  for (const next of chunk.imports ?? []) walk(next)
}
walk(Object.keys(manifest).find((key) => manifest[key] === entry))

const files = []
const list = (dir) => {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) {
      if (name !== ".vite") list(full)
    } else files.push(full)
  }
}
list(out)

const MB = (n) => Math.round((n / 1024 / 1024) * 100) / 100
const NEVER_RUN =
  /^(paylink_email|paylink_direct|alpha_account_test|password_fpc|sponsor_fpc|HandshakeRegistry|oidc_key_registry|link_locator)-/
const groupOf = (rel, name) => {
  if (initial.has(rel)) return "plugin entry, loaded with the plugin"
  if (/\.wasm$/.test(name)) return "wasm (acvm, noirc_abi, sqlite)"
  if (/^(barretenberg|main\.worker|thread\.worker)/.test(name))
    return "bb.js prover (one of two builds loads)"
  if (/^(private_kernel|hiding_kernel)/.test(name)) {
    return /simulated/.test(name) ? "kernel circuits, simulation" : "kernel circuits, proving"
  }
  if (NEVER_RUN.test(name)) return "contract artifacts no plugin flow runs"
  if (name.endsWith(".js"))
    return /^(index|worker|ccip)-/.test(name) ? "other js" : "contract artifacts the flows run"
  return "other assets"
}
const groups = {}
for (const file of files) {
  const rel = path.relative(out, file)
  if (rel.endsWith(".html")) continue
  const bytes = readFileSync(file)
  const g = (groups[groupOf(rel, path.basename(rel))] ??= { files: 0, raw: 0, gzip: 0 })
  g.files += 1
  g.raw += bytes.length
  g.gzip += gzipSync(bytes).length
}
const largest = files
  .filter((f) => f.endsWith(".js") || /\.wasm/.test(f))
  .map((f) => ({ file: path.relative(out, f), mb: MB(statSync(f).size) }))
  .sort((a, b) => b.mb - a.mb)
  .slice(0, 12)
const report = Object.fromEntries(
  Object.entries(groups).map(([k, g]) => [
    k,
    { files: g.files, rawMB: MB(g.raw), gzipMB: MB(g.gzip) },
  ]),
)
console.log(JSON.stringify({ report, largest }, null, 2))
