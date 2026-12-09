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
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"

// A worktree's diff can pass the 1 MiB that execFileSync keeps by default.
const run = (cmd, cwd, args) =>
  execFileSync(cmd, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 1 << 30,
  })
const git = (cwd, ...args) => run("git", cwd, args).trimEnd()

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
      // A prunable entry's directory is gone, so it has nothing to diff.
      if (lines.some((l) => l.startsWith("prunable"))) return {}
      return { path: field("worktree"), branch: field("branch")?.replace(/^refs\/heads\//, "") }
    })
    .filter((wt) => wt.path && wt.branch)
}

/**
 * Members in stack order, bottom first, each with the base its PR diffs against. `declared` maps
 * a branch to its open PR's base, which wins. Otherwise the base is the closest member below it,
 * or the trunk. `isAncestor(a, b)` says whether a's head is in b's history.
 */
export function order(members, isAncestor, trunk, declared = new Map()) {
  const number = (m) => Number(m.issue.slice(4))
  // Two branches at one commit are each other's ancestor: the lower issue number goes below.
  const below = (m) =>
    members.filter(
      (o) => o !== m && isAncestor(o, m) && !(isAncestor(m, o) && number(o) > number(m)),
    )
  const baseOf = (m) => {
    if (declared.has(m.branch)) return declared.get(m.branch)
    const lower = below(m)
    const closest = lower
      .filter((o) => lower.every((p) => p === o || isAncestor(p, o)))
      .sort((a, b) => number(b) - number(a))[0]
    return closest?.branch ?? trunk
  }
  const base = new Map(members.map((m) => [m, baseOf(m)]))
  const depth = (m, seen = new Set()) => {
    const parent = members.find((o) => o.branch === base.get(m))
    return parent && !seen.has(parent) ? 1 + depth(parent, seen.add(m)) : 0
  }
  return [...members]
    .sort((a, b) => depth(a) - depth(b) || number(a) - number(b))
    .map((m) => ({ path: m.path, branch: m.branch, issue: m.issue, base: base.get(m) }))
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
  const contains = (ref, head) => {
    try {
      git(cwd, "merge-base", "--is-ancestor", ref, head)
      return true
    } catch {
      return false
    }
  }
  // A member whose head is already on the trunk has no commits for another PR to build on.
  const isAncestor = (a, b) => !contains(a.branch, trunk) && contains(a.branch, b.branch)
  // An open PR's base holds even when its lower PR has commits the upper one lacks.
  const declared = new Map()
  for (const m of members) {
    try {
      const pr = JSON.parse(run("gh", cwd, ["pr", "view", m.branch, "--json", "baseRefName,state"]))
      if (pr.state !== "OPEN") continue
      const member = members.find((o) => o.branch === pr.baseRefName)
      declared.set(m.branch, member ? member.branch : `origin/${pr.baseRefName}`)
    } catch {}
  }
  const stack = {
    umbrella: umbrella.toUpperCase(),
    title,
    updatedAt: new Date().toISOString(),
    worktrees: order(members, isAncestor, trunk, declared),
  }
  const dir = stacksDir(cwd)
  mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `${stack.umbrella}.json`)
  writeFileSync(file, `${JSON.stringify(stack, null, 2)}\n`)
  return { file, ...stack }
}

/** One worktree's changes against its base, committed or not, untracked files included. */
function worktreeDiff(wt) {
  if (!existsSync(wt.path)) return "(missing: the worktree's directory no longer exists)"
  const base = git(wt.path, "merge-base", wt.base, "HEAD")
  const tracked = git(wt.path, "diff", "-U1", base)
  const untracked = git(wt.path, "ls-files", "--others", "--exclude-standard")
    .split("\n")
    .filter(Boolean)
    .map((f) => {
      try {
        return run("git", wt.path, ["diff", "-U1", "--no-index", "--", "/dev/null", f])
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
