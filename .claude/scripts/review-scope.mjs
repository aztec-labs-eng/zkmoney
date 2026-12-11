#!/usr/bin/env node
/**
 * Picks what a local review reads: the scopes with changes, the branch the work merges into, the
 * diff of one scope, and which optional review passes have something to run on. review-as-team,
 * review-as-codex and start-review share it.
 *
 *   review-scope.mjs scopes          Prints { uncommitted, unpushed, pr, ahead, base }.
 *   review-scope.mjs base            Prints the branch the work merges into.
 *   review-scope.mjs diff <scope> [<out>]
 *     Writes the diff of uncommitted | unpushed | branch | <PR number> to <out>, or to a fresh
 *     temporary file, and prints its path.
 *   review-scope.mjs passes <diff>   Prints which of the learnings, team and guidelines passes run.
 */

import { execFileSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const here = path.dirname(fileURLToPath(import.meta.url))

// A diff can pass the 1 MiB that execFileSync keeps by default.
const run = (cmd, cwd, args) =>
  execFileSync(cmd, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 1 << 30,
  })
const git = (cwd, ...args) => run("git", cwd, args).trimEnd()
const attempt = (fn) => {
  try {
    return fn()
  } catch {
    return undefined
  }
}
const ghCli = (cwd, ...args) => run("gh", cwd, args).trim()

/**
 * The branch the work merges into: the PR's base if the branch has a PR, otherwise the branch
 * below it in a stack, otherwise the remote's default branch.
 */
export function baseBranch(cwd, gh = ghCli) {
  const pr = attempt(() => gh(cwd, "pr", "view", "--json", "baseRefName", "-q", ".baseRefName"))
  if (pr) return pr
  const parent = attempt(() => run(path.join(here, "stack-parent"), cwd, []).trim())
  if (parent) return parent
  const head = attempt(() => git(cwd, "symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD"))
  if (head) return head.replace(/^origin\//, "")
  return gh(cwd, "repo", "view", "--json", "defaultBranchRef", "-q", ".defaultBranchRef.name")
}

/** Untracked files as new-file diffs against /dev/null. */
function untracked(cwd) {
  return git(cwd, "ls-files", "--others", "--exclude-standard")
    .split("\n")
    .filter(Boolean)
    .map((f) => {
      try {
        return run("git", cwd, ["diff", "-U1", "--no-index", "--", "/dev/null", f])
      } catch (e) {
        return e.stdout ?? ""
      }
    })
}

/**
 * The diff of one scope. Tracked changes are one diff of the working tree against one base, so a
 * line added and later removed nets out whichever side of the index each change sits on.
 */
export function scopeDiff(cwd, scope, gh = ghCli) {
  if (/^\d+$/.test(scope)) return gh(cwd, "pr", "diff", scope)
  let base
  if (scope === "uncommitted") base = ["HEAD"]
  else if (scope === "unpushed")
    base = attempt(() => git(cwd, "rev-parse", "--verify", "-q", "@{u}"))
      ? ["--merge-base", "@{u}"]
      : ["--merge-base", `origin/${baseBranch(cwd, gh)}`]
  else if (scope === "branch")
    base = [git(cwd, "merge-base", `origin/${baseBranch(cwd, gh)}`, "HEAD")]
  else throw new Error(`unknown scope ${scope}: use uncommitted, unpushed, branch or a PR number`)
  return [git(cwd, "diff", "-U1", ...base), ...untracked(cwd)].filter(Boolean).join("\n")
}

/** Which scopes have changes, for the scope question, and the base the branch diffs against. */
export function scopes(cwd, gh = ghCli) {
  const base = baseBranch(cwd, gh)
  const pr = attempt(() => JSON.parse(gh(cwd, "pr", "view", "--json", "number,title")))
  return {
    uncommitted: git(cwd, "status", "--porcelain") !== "",
    unpushed: Boolean(attempt(() => git(cwd, "log", "@{u}..HEAD", "--oneline"))),
    pr: pr ? { number: pr.number, title: pr.title } : null,
    ahead: Number(attempt(() => git(cwd, "rev-list", "--count", `origin/${base}..HEAD`)) ?? 0),
    base,
  }
}

/** Whether team-rules.md holds a rule: a `- **` line outside a code block. */
export function hasTeamRules(text) {
  let fenced = false
  for (const line of text.split("\n")) {
    if (line.startsWith("```")) fenced = !fenced
    else if (!fenced && line.startsWith("- **")) return true
  }
  return false
}

/** Whether a diff touches wallet code, which the wallet architecture guidelines govern. */
export function touchesWallet(diff) {
  return /^diff --git a\/.* b\/packages\/(web-wallet|wallet-features|front-core|passkey-web)\//m.test(
    diff,
  )
}

/** The optional passes start-review runs over a diff. The scope, claude and codex passes always run. */
export function passes(cwd, diff) {
  const read = (file) => attempt(() => readFileSync(file, "utf8")) ?? ""
  const root = git(cwd, "rev-parse", "--show-toplevel")
  return {
    learnings: read(path.join(os.homedir(), ".claude/local-review/my-learnings.md")).trim() !== "",
    team: hasTeamRules(read(path.join(root, ".claude/review/team-rules.md"))),
    guidelines: touchesWallet(diff),
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [cmd, ...rest] = process.argv.slice(2)
  const cwd = process.cwd()
  if (cmd === "scopes") {
    console.log(JSON.stringify(scopes(cwd), null, 2))
  } else if (cmd === "base") {
    console.log(baseBranch(cwd))
  } else if (cmd === "diff" && rest[0]) {
    const out = rest[1] ?? path.join(mkdtempSync(path.join(os.tmpdir(), "review-diff-")), "diff")
    writeFileSync(out, scopeDiff(cwd, rest[0]))
    console.log(out)
  } else if (cmd === "passes" && rest[0] && existsSync(rest[0])) {
    console.log(JSON.stringify(passes(cwd, readFileSync(rest[0], "utf8"))))
  } else {
    console.error(
      "usage: review-scope.mjs scopes | base | diff <uncommitted|unpushed|branch|PR> [out] | passes <diff>",
    )
    process.exit(2)
  }
}
