#!/usr/bin/env node
// Checks the lines a refactor slice adds against the preamble rules that lint does not cover
// (docs/proposals/web-wallet-refactor-preamble.md). Usage: node scripts/slice-check.mjs [base]
// A line ending in `// slice-check-ignore: <reason>` is skipped; an ignore with no reason is a hit.
// The base must be an ancestor of HEAD: a stale or missing base would count its own commits as added.
import { execFileSync } from "node:child_process"
import path from "node:path"

const base = process.argv[2] ?? "origin/next"
const SCOPE = ["packages/web-wallet", "packages/front-core", "packages/passkey-web"]

const isTest = (f) => /\/(test|e2e)\/|\.(test|spec)\.tsx?$/.test(f)
const isView = (f) => !isTest(f) && (f.endsWith(".tsx") || /\/use[A-Z]\w*\.ts$/.test(f))
const isComponent = (f) => !isTest(f) && f.endsWith(".tsx")
// The module a vi.mock names; a call Prettier wrapped names it on the next line.
const SPEC = /^\s*["'`]([^"'`]+)["'`]/
const mockSpec = (text, next) => {
  const call = /\bvi\.mock\(\s*(.*)$/.exec(text)?.[1]
  if (call === undefined) return undefined
  return SPEC.exec(call)?.[1] ?? (call.trim() === "" ? SPEC.exec(next ?? "")?.[1] : undefined)
}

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
    match: /\b(title|label|placeholder|aria-label|alt)="[^"]*[A-Za-z]/,
  },
  {
    name: "copy-assertion",
    applies: isTest,
    match:
      /(toThrow|toBe|toEqual|toContain|toMatch|toHaveTextContent)\(\s*["'`][^"'`]*\s[^"'`]*["'`]/,
  },
  // An edit to a mock the base already had is not a new one: the same module, or where git moved it.
  {
    name: "vi-mock",
    applies: isTest,
    match: /\bvi\.mock\(/,
    edit: (f, text, next) => {
      const spec = mockSpec(text, next)
      return spec !== undefined && removedMocks.has(`${f} ${resolveMock(spec, f, headFiles)}`)
    },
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

// A mock specifier resolves to a repo path at its revision: the base for a removed line, HEAD for
// an added one. A removed mock's module maps through git's renames to where HEAD keeps it.
const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28 })
const mergeBase = git("merge-base", base, "HEAD").trim()
const tree = (rev) => new Set(git("ls-tree", "-r", "--name-only", rev).split("\n"))
const baseFiles = tree(mergeBase)
const headFiles = tree("HEAD")
const renames = new Map(
  git("diff", "-M", "--name-status", `${base}...HEAD`)
    .split("\n")
    .filter((row) => row.startsWith("R"))
    .map((row) => row.split("\t").slice(1)),
)
const EXT = ["", ".ts", ".tsx", ".js", ".mjs", "/index.ts", "/index.tsx"]
function resolveMock(spec, file, files) {
  if (!spec.startsWith(".")) return spec
  const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), spec))
  return EXT.map((ext) => target + ext).find((p) => files.has(p)) ?? target
}

const added = []
const removedMocks = new Set()
let oldFile = null
let file = null
let line = 0
let removed = []
const flushRemoved = () => {
  removed.forEach((text, i) => {
    const spec = mockSpec(text, removed[i + 1])
    if (spec === undefined) return
    const target = resolveMock(spec, oldFile, baseFiles)
    removedMocks.add(`${file} ${renames.get(target) ?? target}`)
  })
  removed = []
}
for (const row of diff.split("\n")) {
  if (!row.startsWith("-") || row.startsWith("--- ")) flushRemoved()
  if (row.startsWith("--- ")) oldFile = row.slice(4).replace(/^a\//, "")
  else if (row.startsWith("+++ "))
    file = /\.tsx?$/.test(row) ? row.slice(4).replace(/^b\//, "") : null
  else if (row.startsWith("@@")) line = Number(/\+(\d+)/.exec(row)[1])
  else if (file && row.startsWith("-")) removed.push(row.slice(1))
  else if (file && row.startsWith("+")) added.push({ file, line: line++, text: row.slice(1) })
}
flushRemoved()

const hits = []
for (const [i, { file, line, text }] of added.entries()) {
  const ignore = IGNORE.exec(text)
  if (ignore && !ignore[2]) hits.push(`${file}:${line} ignore-without-reason ${text.trim()}`)
  if (ignore) continue
  const next = added[i + 1]?.file === file ? added[i + 1].text : undefined
  for (const rule of RULES) {
    if (rule.applies(file) && rule.match.test(text) && !rule.edit?.(file, text, next))
      hits.push(`${file}:${line} ${rule.name} ${text.trim()}`)
  }
}

for (const hit of hits) console.log(hit)
console.log(hits.length === 0 ? "slice-check: no hits" : `slice-check: ${hits.length} hit(s)`)
process.exit(hits.length === 0 ? 0 : 1)
