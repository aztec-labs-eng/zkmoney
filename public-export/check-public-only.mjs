#!/usr/bin/env node
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const source = dirname(fileURLToPath(import.meta.url))
const publicRepo = resolve(process.argv[2] ?? "")
const exportTree = resolve(process.argv[3] ?? "")
if (!process.argv[2] || !process.argv[3]) throw new Error("Usage: check-public-only.mjs PUBLIC_CHECKOUT EXPORT_TREE")
const retired = new Set(JSON.parse(readFileSync(join(source, "retired-public-paths.json"), "utf8")))
const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: publicRepo }).toString().split("\0").filter(Boolean)
const nitroPath = "vendor/oxide/l1-contracts/lib/nitro-validator"
const nitroIsGitlink = execFileSync("git", ["ls-files", "--stage", "--", nitroPath], { cwd: publicRepo })
  .toString()
  .startsWith("160000 ")
const unaccounted = tracked.filter(
  (path) => !existsSync(join(exportTree, path)) && !retired.has(path) && !(path === nitroPath && nitroIsGitlink),
)
if (unaccounted.length) {
  throw new Error(`Public-owned files need reconciliation before export:\n${unaccounted.join("\n")}`)
}
console.log(`Public-only guard passed: ${tracked.length} tracked paths; ${tracked.filter((path) => retired.has(path)).length} retired paths`)
