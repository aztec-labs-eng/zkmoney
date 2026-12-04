import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { after, test } from "node:test"
import { fileURLToPath } from "node:url"

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "slice-loc.mjs")
const repo = mkdtempSync(path.join(tmpdir(), "slice-loc-"))
after(() => rmSync(repo, { recursive: true, force: true }))

const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim()
const write = (file, lines) => {
  mkdirSync(path.dirname(path.join(repo, file)), { recursive: true })
  writeFileSync(path.join(repo, file), "x\n".repeat(lines))
}
// A tree object stands in for a commit, so the fixture needs no git identity.
const snapshot = () => {
  git("add", "-A")
  return git("write-tree")
}
const sliceLoc = (...args) => sliceLocIn(repo, ...args)
const sliceLocIn = (cwd, ...args) =>
  JSON.parse(execFileSync(process.execPath, [SCRIPT, ...args, "--json"], { cwd }).toString())

git("init", "-q")
write("packages/front-core/src/engine/transfers.ts", 10)
write("packages/front-core/test/transfers.test.ts", 4)
write("packages/web-wallet/src/app.tsx", 3)
write("packages/web-wallet/src/styles.css", 2)
write("packages/web-wallet/vite.config.ts", 1)
write("packages/web-wallet/README.md", 50)
write("packages/sdk/src/other.ts", 50)
const base = snapshot()
write("packages/front-core/src/engine/transfers.ts", 6)
write("packages/front-core/src/storageMigrations/transfers.ts", 4)
write("packages/web-wallet/src/storageMigrations/old.ts", 2)
const head = snapshot()
write("packages/passkey-web/src/untracked.ts", 5)

test("counts app source, storage migrations and tests per package and in total", () => {
  const out = sliceLoc("--base", base, "--head", head)
  assert.deepEqual(out["front-core"], {
    app: { base: 10, head: 6, delta: -4 },
    storageMigrations: { base: 0, head: 4, delta: 4 },
    tests: { base: 4, head: 4, delta: 0 },
  })
  assert.deepEqual(out["web-wallet"].app, { base: 6, head: 6, delta: 0 })
  assert.deepEqual(out.total, {
    app: { base: 16, head: 12, delta: -4 },
    storageMigrations: { base: 0, head: 6, delta: 6 },
    tests: { base: 4, head: 4, delta: 0 },
  })
})

test("without --head it counts the working tree, untracked files included", () => {
  const out = sliceLoc("--base", base)
  assert.equal(out.head, "working tree")
  assert.deepEqual(out["passkey-web"].app, { base: 0, head: 5, delta: 5 })
  assert.deepEqual(out.total.app, { base: 16, head: 17, delta: 1 })
})

test("counts the same from a subdirectory", () => {
  const sub = path.join(repo, "packages/web-wallet")
  assert.deepEqual(
    sliceLocIn(sub, "--base", base, "--head", head),
    sliceLoc("--base", base, "--head", head),
  )
  assert.deepEqual(sliceLocIn(sub, "--base", base), sliceLoc("--base", base))
})
