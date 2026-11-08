import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { after, test } from "node:test"
import { fileURLToPath } from "node:url"

const WEB = "packages/web-wallet/src/features/x/store.ts"

test("store-map reads the repository's tree from a subdirectory", () => {
  const repo = mkdtempSync(path.join(tmpdir(), "store-map-"))
  after(() => rmSync(repo, { recursive: true, force: true }))
  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim()
  git("init", "-q")
  mkdirSync(path.join(repo, path.dirname(WEB)), { recursive: true })
  writeFileSync(path.join(repo, WEB), `walletStorage.getItem("k")\n`)
  git("add", "-A")
  // A tree object stands in for a commit, so the fixture needs no git identity.
  const tree = git("write-tree")
  const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "store-map.mjs")
  const out = execFileSync(process.execPath, [script, tree, "--json"], {
    cwd: path.join(repo, "packages/web-wallet"),
  })
  assert.deepEqual(JSON.parse(out.toString()).files, { [WEB]: ["walletStorage"] })
})
