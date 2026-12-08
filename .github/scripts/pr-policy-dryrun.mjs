#!/usr/bin/env node
/**
 * Runs pr-policy and greptile-gate read-only over the last PRs merged into main and prints their
 * verdicts. It sets no status. Usage: node pr-policy-dryrun.mjs [count] [--details]
 */

import { execFileSync } from "node:child_process"
import * as gate from "./greptile-gate.mjs"
import * as policy from "./pr-policy.mjs"

const repo =
  process.env.GITHUB_REPOSITORY ??
  execFileSync("gh", ["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"], {
    encoding: "utf8",
  }).trim()
const count = Number(process.argv.find((a) => /^\d+$/.test(a)) ?? 60)
const details = process.argv.includes("--details")

const merged = JSON.parse(
  execFileSync(
    "gh",
    [
      "pr",
      "list",
      "-R",
      repo,
      "--state",
      "merged",
      "--base",
      "main",
      "--limit",
      String(count),
      "--json",
      "number,author",
    ],
    { encoding: "utf8" },
  ),
)

const RULES = [
  "title",
  "linear parent",
  "unique issue",
  "body",
  "size",
  "stack",
  "siblings",
  "assignee",
  "docs",
  "CLAUDE.md size",
]
const mark = (ok) => (ok === undefined ? "-" : { true: "ok", false: "FAIL", null: "skip" }[ok])
const failures = Object.fromEntries([...RULES, "greptile"].map((r) => [r, 0]))
const lines = [`| PR | ${RULES.join(" | ")} | greptile |`, `|${" --- |".repeat(RULES.length + 2)}`]
const notes = []

for (const { number, author } of merged) {
  if (author.login === "app/labsbox") {
    lines.push(`| #${number} | ${RULES.map(() => "skip").join(" | ")} | skip |`)
    continue
  }
  const rows = policy.evaluate(await policy.gather(repo, number, process.env))
  const by = Object.fromEntries(rows.map((r) => [r.rule, r]))
  const greptile = gate.verdict(gate.gather(repo, number))
  for (const r of rows) if (r.ok === false) failures[r.rule]++
  if (!greptile.pass) failures.greptile++
  lines.push(
    `| #${number} | ${RULES.map((r) => mark(by[r]?.ok)).join(" | ")} | ${
      greptile.pass ? "ok" : "FAIL"
    } |`,
  )
  notes.push(
    `#${number}`,
    ...rows.filter((r) => r.ok !== true).map((r) => `  ${r.rule}: ${r.reason}`),
    ...(greptile.pass ? [] : [`  greptile: ${greptile.description}`]),
  )
  // The search API allows 30 requests a minute.
  await new Promise((resolve) => setTimeout(resolve, 2000))
}

console.log(lines.join("\n"))
console.log(`\nFailures of ${merged.length}: ${JSON.stringify(failures)}`)
if (details) console.log(`\n${notes.join("\n")}`)
