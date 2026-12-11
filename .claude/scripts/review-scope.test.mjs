import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"

import { baseBranch, hasTeamRules, scopeDiff, touchesWallet } from "./review-scope.mjs"

const noGh = () => {
  throw new Error("no gh")
}

function repo() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "review-scope-"))
  const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" })
  git("init", "-q", "-b", "feature")
  writeFileSync(path.join(dir, "a.txt"), "one\n")
  git("add", "a.txt")
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "a")
  return { dir, git }
}

test("a team rule counts only outside a code block", () => {
  assert.equal(hasTeamRules("# Rules\n\n```markdown\n- **Example** (seen 2x)\n```\n"), false)
  assert.equal(hasTeamRules("## someone\n\n- **Real rule** (seen 3x) — do this.\n"), true)
})

test("only a diff of wallet packages runs the guidelines pass", () => {
  assert.equal(
    touchesWallet("diff --git a/packages/front-core/x.ts b/packages/front-core/x.ts\n"),
    true,
  )
  assert.equal(touchesWallet("diff --git a/packages/sdk/x.ts b/packages/sdk/x.ts\n"), false)
})

test("the uncommitted diff holds untracked files and nets out a line added then removed", () => {
  const { dir, git } = repo()
  writeFileSync(path.join(dir, "a.txt"), "one\nphantom\n")
  git("add", "a.txt")
  writeFileSync(path.join(dir, "a.txt"), "one\ntwo\n")
  writeFileSync(path.join(dir, "new.txt"), "fresh\n")
  const diff = scopeDiff(dir, "uncommitted", noGh)
  assert.match(diff, /^\+two$/m)
  assert.match(diff, /^\+fresh$/m)
  assert.doesNotMatch(diff, /phantom/)
})

test("an open PR's base wins over the remote's default branch", () => {
  const { dir, git } = repo()
  git("update-ref", "refs/remotes/origin/main", "HEAD")
  git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
  assert.equal(baseBranch(dir, noGh), "main")
  assert.equal(
    baseBranch(dir, () => "release/1"),
    "release/1",
  )
})
