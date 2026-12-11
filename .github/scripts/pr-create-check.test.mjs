import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { prCreateCheck, problems, segments } from "./pr-create-check.mjs"

const BODY = `## Motivation\n\nWhy.\n\n## Approach\n\nHow.\n\n![The change](https://example.com/d.png)\n\n## Changes\n\n- A check.\n\nCloses ZKM-1\nPart of ZKM-2\n`
const dir = mkdtempSync(join(tmpdir(), "pr-create-check-"))
writeFileSync(join(dir, "body.md"), BODY)
writeFileSync(
  join(dir, "bad.md"),
  "Fixes things.\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)\n",
)

const git = (...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim()
git("init", "-q", "-b", "feature")
git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "a")
const record = (line) =>
  writeFileSync(join(dir, git("rev-parse", "--git-path", "local-review-head")), line)
record(`${git("rev-parse", "HEAD")} feature\n`)

const TITLE = "fix(web-wallet): keep the balance (ZKM-1)"
const run = (command) => problems(command, dir)

test("a draft with a conforming title and body file passes", () => {
  assert.deepEqual(
    run(`gh pr create --draft --base main --title "${TITLE}" --body-file body.md`),
    [],
  )
  assert.deepEqual(run(`git push -u origin HEAD && gh pr create -d -t '${TITLE}' -F body.md`), [])
})

test("a PR needs a review of its branch at or below its head", () => {
  const command = `gh pr create --draft --title "${TITLE}" --body-file body.md`
  const head = git("rev-parse", "HEAD")
  record(`${head} other-branch\n`)
  assert.deepEqual(run(command), [
    "no `start-review` on this branch reviewed its head or a commit below it",
  ])
  record(`${head} feature\n`)
  assert.deepEqual(run(command), [])
})

test("a PR that is not a draft, or has no title or body, fails", () => {
  assert.deepEqual(run(`gh pr create --fill`), [
    "the PR is not a `--draft`",
    "`--fill` skips the title and body checks",
    "there is no `--title`",
    "there is no `--body-file`",
  ])
})

test("a feature-branch base fails, and a long-lived base skips the checks", () => {
  assert.deepEqual(
    run(`gh pr create --draft --base gj/feature --title "${TITLE}" --body-file body.md`),
    ["the base `gj/feature` is a feature branch: stack the PR with `gh stack link`"],
  )
  assert.deepEqual(run(`gh pr create --base next --title "wip"`), [])
})

test("the title and body rules apply to create and edit", () => {
  assert.deepEqual(run(`gh pr edit 5 --title "Fix stuff" --body-file bad.md`), [
    "the title is not `type(scope): subject`",
    "the title does not end with `(ZKM-n)`",
    "the body lacks ## Motivation, ## Approach, ## Changes",
    "the body has no `Closes <sub-issue>` line",
    "the body has no `Part of <umbrella>` line",
    "the body has no image",
    "the body has a tool footer",
  ])
  assert.deepEqual(
    run(`gh pr edit 5 --title "fix(web-wallet): keep it (ZKM-3)" --body-file body.md`),
    ["the body closes ZKM-1, not the title's ZKM-3"],
  )
  assert.deepEqual(run(`gh pr edit 5 --add-label ci-draft`), [])
})

test("a title or body built at run time cannot be checked", () => {
  assert.deepEqual(run(`gh pr create --draft --title "${TITLE}" --body "$(cat body.md)"`), [
    "the title or body is built when the command runs: pass a literal `--title` and `--body-file`",
  ])
})

test("the shell splitter keeps quoted operators inside words", () => {
  assert.deepEqual(segments(`echo "a && b" ; gh pr view`), [
    ["echo", "a && b"],
    ["gh", "pr", "view"],
  ])
})

test("the hook denies with the reasons, and ignores other commands", () => {
  const out = prCreateCheck({ tool_input: { command: "gh pr create --fill" }, cwd: dir })
  assert.equal(out.hookSpecificOutput.permissionDecision, "deny")
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /not a `--draft`/)
  assert.equal(prCreateCheck({ tool_input: { command: "gh pr view 5" }, cwd: dir }), undefined)
})
