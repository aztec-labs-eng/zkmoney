#!/usr/bin/env node
// Checks the lines a refactor slice adds against the preamble rules that lint does not cover
// (docs/proposals/web-wallet-refactor-preamble.md). Usage: node scripts/slice-check.mjs [base]
// A line ending in `// slice-check-ignore: <reason>` is skipped; an ignore with no reason is a hit.
// The base must be an ancestor of HEAD: a stale or missing base would count its own commits as added.
import { execFileSync } from "node:child_process"

const base = process.argv[2] ?? "origin/next"
const SCOPE = ["packages/web-wallet", "packages/front-core", "packages/passkey-web"]

const isTest = (f) => /\/(test|e2e)\/|\.(test|spec)\.tsx?$/.test(f)
const isView = (f) => !isTest(f) && (f.endsWith(".tsx") || /\/use[A-Z]\w*\.ts$/.test(f))
const isComponent = (f) => !isTest(f) && f.endsWith(".tsx")
const mockTarget = (text) => /\bvi\.mock\(\s*["'`]([^"'`]+)/.exec(text)?.[1]

const RULES = [
  { name: "throw-error", applies: (f) => !isTest(f), match: /\bthrow new Error\(/ },
  {
    name: "message-in-state",
    applies: isView,
    match: /set\w+\(.*\.message|^\s*(?!return\b)[^=]*\.message\s*\}?\)?\s*$/,
  },
  { name: "jsx-text", applies: isComponent, match: /(?<![=-])>\s*[A-Za-z][^<{}]*<[/A-Za-z]/ },
  {
    name: "jsx-attr-literal",
    applies: isComponent,
    match: /\b(title|label|placeholder|aria-label)="[^"]*[A-Za-z]/,
  },
  {
    name: "copy-assertion",
    applies: isTest,
    match:
      /(toThrow|toBe|toEqual|toContain|toMatch|toHaveTextContent)\(\s*["'`][^"'`]*\s[^"'`]*["'`]/,
  },
  // An edit to a mock the base already had is not a new one.
  {
    name: "vi-mock",
    applies: isTest,
    match: /\bvi\.mock\(/,
    edit: (f, text) => removedMocks.has(`${f} ${mockTarget(text)}`),
  },
  { name: "timer-in-view", applies: isView, match: /\b(setInterval|setTimeout)\(/ },
]
const IGNORE = /\/\/\s*slice-check-ignore\b(:\s*(\S.*))?/

try {
  execFileSync("git", ["merge-base", "--is-ancestor", base, "HEAD"], { stdio: "ignore" })
} catch {
  console.error(
    `slice-check: ${base} is missing or not an ancestor of HEAD. Fetch it and rebase onto it first ` +
      "(for example `git fetch origin next`).",
  )
  process.exit(2)
}

const diff = execFileSync(
  "git",
  ["diff", "-U0", "--diff-filter=AMR", `${base}...HEAD`, "--", ...SCOPE],
  {
    encoding: "utf8",
    maxBuffer: 1 << 28,
  },
)

const added = []
const removedMocks = new Set()
let file = null
let line = 0
for (const row of diff.split("\n")) {
  if (row.startsWith("+++ ")) file = /\.tsx?$/.test(row) ? row.slice(4).replace(/^b\//, "") : null
  else if (row.startsWith("--- ")) continue
  else if (row.startsWith("@@")) line = Number(/\+(\d+)/.exec(row)[1])
  else if (file && row.startsWith("-") && mockTarget(row))
    removedMocks.add(`${file} ${mockTarget(row)}`)
  else if (file && row.startsWith("+")) added.push({ file, line: line++, text: row.slice(1) })
}

const hits = []
for (const { file, line, text } of added) {
  const ignore = IGNORE.exec(text)
  if (ignore && !ignore[2]) hits.push(`${file}:${line} ignore-without-reason ${text.trim()}`)
  if (ignore) continue
  for (const rule of RULES) {
    if (rule.applies(file) && rule.match.test(text) && !rule.edit?.(file, text))
      hits.push(`${file}:${line} ${rule.name} ${text.trim()}`)
  }
}

for (const hit of hits) console.log(hit)
console.log(hits.length === 0 ? "slice-check: no hits" : `slice-check: ${hits.length} hit(s)`)
process.exit(hits.length === 0 ? 0 : 1)
