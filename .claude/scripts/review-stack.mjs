#!/usr/bin/env node
/**
 * Finds the worktrees of one change and writes the stack file that start-review and the Local
 * Review extension share. A change is one Linear umbrella with a sub-issue per PR, and each PR
 * lives in its own worktree, stacked or not yet.
 *
 *   review-stack.mjs find --umbrella ZKM-1 --title "<title>" --issues ZKM-2,ZKM-3
 *     Writes <git common dir>/local-review/stacks/ZKM-1.json and prints it.
 *   review-stack.mjs diff <stack file> <out>
 *     Writes one diff of every worktree against its base, each under a `### PR` header.
 */

import { execFileSync } from "node:child_process"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"

const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trimEnd()

/** The sub-issue a branch names through its `zkm-<n>`, if it is one of `issues`. */
export function issueOf(branch, issues) {
  const n = /zkm-(\d+)/i.exec(branch ?? "")?.[1]
  return n ? issues.find((issue) => issue.toUpperCase() === `ZKM-${n}`) : undefined
}

/** The worktrees `git worktree list --porcelain` prints, with their branches. */
export function parseWorktrees(porcelain) {
  return porcelain
    .split("\n\n")
    .map((block) => {
      const lines = block.split("\n")
      const field = (name) => lines.find((l) => l.startsWith(`${name} `))?.slice(name.length + 1)
      return { path: field("worktree"), branch: field("branch")?.replace(/^refs\/heads\//, "") }
    })
    .filter((wt) => wt.path && wt.branch)
}

/**
 * Members in stack order, bottom first, each with the base its PR diffs against: the closest
 * member below it, or the trunk. `isAncestor(a, b)` says whether a's head is in b's history.
 */
export function order(members, isAncestor, trunk) {
  const below = (m) => members.filter((o) => o !== m && isAncestor(o, m))
  const number = (m) => Number(m.issue.slice(4))
  const depth = new Map(members.map((m) => [m, below(m).length]))
  return [...members]
    .sort((a, b) => depth.get(a) - depth.get(b) || number(a) - number(b))
    .map((m) => {
      const lower = below(m)
      const closest = lower.find((o) => lower.every((p) => p === o || isAncestor(p, o)))
      return { path: m.path, branch: m.branch, issue: m.issue, base: closest?.branch ?? trunk }
    })
}

function stacksDir(cwd) {
  return path.join(
    path.resolve(cwd, git(cwd, "rev-parse", "--git-common-dir")),
    "local-review",
    "stacks",
  )
}

function find(cwd, { umbrella, title, issues }) {
  const ids = issues.split(",").map((s) => s.trim().toUpperCase())
  const members = parseWorktrees(git(cwd, "worktree", "list", "--porcelain"))
    .map((wt) => ({ ...wt, issue: issueOf(wt.branch, ids) }))
    .filter((wt) => wt.issue)
  let trunk = "origin/main"
  try {
    trunk = git(cwd, "symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD")
  } catch {}
  const isAncestor = (a, b) => {
    try {
      git(cwd, "merge-base", "--is-ancestor", a.branch, b.branch)
      return true
    } catch {
      return false
    }
  }
  const stack = {
    umbrella: umbrella.toUpperCase(),
    title,
    updatedAt: new Date().toISOString(),
    worktrees: order(members, isAncestor, trunk),
  }
  const dir = stacksDir(cwd)
  mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `${stack.umbrella}.json`)
  writeFileSync(file, `${JSON.stringify(stack, null, 2)}\n`)
  return { file, ...stack }
}

/** One worktree's changes against its base, committed or not, untracked files included. */
function worktreeDiff(wt) {
  const base = git(wt.path, "merge-base", wt.base, "HEAD")
  const tracked = git(wt.path, "diff", "-U1", base)
  const untracked = git(wt.path, "ls-files", "--others", "--exclude-standard")
    .split("\n")
    .filter(Boolean)
    .map((f) => {
      try {
        return execFileSync("git", ["diff", "-U1", "--no-index", "--", "/dev/null", f], {
          cwd: wt.path,
          encoding: "utf8",
        })
      } catch (e) {
        return e.stdout ?? ""
      }
    })
  return [tracked, ...untracked].filter(Boolean).join("\n")
}

function diff(stackFile, out) {
  const stack = JSON.parse(readFileSync(stackFile, "utf8"))
  const parts = stack.worktrees.map(
    (wt) =>
      `### PR ${wt.issue} branch ${wt.branch} worktree ${wt.path} base ${wt.base}\n${worktreeDiff(
        wt,
      )}\n`,
  )
  writeFileSync(out, parts.join("\n"))
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [cmd, ...rest] = process.argv.slice(2)
  if (cmd === "find") {
    const opts = {}
    for (let i = 0; i < rest.length; i += 2) opts[rest[i].replace(/^--/, "")] = rest[i + 1]
    console.log(JSON.stringify(find(process.cwd(), opts), null, 2))
  } else if (cmd === "diff") {
    diff(rest[0], rest[1])
  } else {
    console.error(
      "usage: review-stack.mjs find --umbrella ID --title T --issues A,B | diff <stack file> <out>",
    )
    process.exit(2)
  }
}
