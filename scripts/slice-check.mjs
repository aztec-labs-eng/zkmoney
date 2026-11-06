#!/usr/bin/env node
// Checks the lines a refactor slice adds against the preamble rules that lint does not cover
// (docs/proposals/web-wallet-refactor-preamble.md). Usage:
//   node scripts/slice-check.mjs [base] [--write-layout-baseline] [--write-store-baseline]
// A line ending in `// slice-check-ignore: <reason>` is skipped; an ignore with no reason is a hit.
// The lines count from the merge base with the target branch, main unless CI3 names another
// (see countFrom).
// The layout check reads the web wallet's imports at HEAD and fails on each one the baseline does not
// list; `--write-layout-baseline` rewrites the baseline from HEAD. The storage check does the
// same for legacy stores and banned browser storage, but `--write-store-baseline` only prunes.
import { execFileSync } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { commentsByLine } from "./comments.mjs"
import { classUsersOf, hasOwnStyles } from "./slice-check-styles.mjs"
import { sessionCalls } from "./sessionAccessor.mjs"
import {
  directUses,
  isWalletSource,
  lacksRemovalCondition,
  readTree,
  storeChannels,
} from "./storeMap.mjs"

// Paths are the repository's, wherever the caller runs.
process.chdir(execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim())

const writeLayoutBaseline = process.argv.includes("--write-layout-baseline")
const writeStoreBaseline = process.argv.includes("--write-store-baseline")
// The branch a PR targets, or the pushed branch (CI3's TARGET_BRANCH).
const TARGET = process.env.TARGET_BRANCH || "main"
const remote = `origin/${TARGET}`
const base = process.argv.slice(2).find((arg) => !arg.startsWith("--")) ?? remote
const SCOPE = ["packages/web-wallet", "packages/front-core", "packages/passkey-web"]

const isTest = (f) => /\/(test|e2e)\/|\.(test|spec)\.tsx?$/.test(f)
const isView = (f) => !isTest(f) && (f.endsWith(".tsx") || /\/use[A-Z]\w*\.ts$/.test(f))
const isComponent = (f) => !isTest(f) && f.endsWith(".tsx")
// A hook can live in a file not named for it; its loops are a view's too.
const HOOK = /^\s*(export\s+)?(function\s+use[A-Z]|const\s+use[A-Z]\w*\s*=)/m
const hookFiles = new Map()
const definesHook = (f) => {
  if (!hookFiles.has(f)) hookFiles.set(f, f.endsWith(".ts") && HOOK.test(readFileSync(f, "utf8")))
  return hookFiles.get(f)
}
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
  // An edit to a mock the base already had is not a new one: the same module, where git moved it,
  // or a module that took code from one the test already mocked.
  {
    name: "vi-mock",
    applies: isTest,
    match: /\bvi\.mock\(/,
    edit: (f, text, next) => {
      const spec = mockSpec(text, next)
      if (spec === undefined) return false
      const target = resolveMock(spec, f, headFiles)
      return removedMocks.has(`${f} ${target}`) || tookMockedCode(f, target)
    },
  },
  // A pace's poll is a timer loop too (`@obsidion/core/cadence`).
  {
    name: "timer-in-view",
    applies: (f) => isView(f) || (!isTest(f) && definesHook(f)),
    match: /\b(setInterval|setTimeout)\(|\bpace\.(every|after|wait)\(/,
  },
  // Lint's tagged-disable rule cannot see a bare `eslint-disable`, which silences it too. These two
  // read the comments that start on the line, not quoted text.
  {
    name: "untagged-disable",
    applies: () => true,
    js: true,
    comment: true,
    match: /eslint-disable(?![^\n]*--\s*ZKM-\d+)/,
  },
  // A block or file-wide disable silences every rule after it, tagged or not.
  {
    name: "wide-disable",
    applies: () => true,
    js: true,
    comment: true,
    match: /eslint-disable(?!-line|-next-line)\b/,
  },
]
const IGNORE = /\/\/\s*slice-check-ignore\b(:\s*(\S.*))?/

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28 })
const tryGit = (...args) => {
  try {
    return git(...args).trim()
  } catch {
    return undefined
  }
}
const fail = (message) => {
  console.error(`slice-check: ${message}`)
  process.exit(2)
}

// The commit the slice's lines are counted from. An explicit base must be an ancestor of HEAD, since
// one that moved since HEAD left it would count its old commits as HEAD's. The default is the merge
// base with the target branch, or HEAD's parent when HEAD is on it. A shallow clone (CI3's) fetches
// the branch and deepens until the merge base is there.
function countFrom() {
  if (base !== remote) {
    if (tryGit("merge-base", "--is-ancestor", base, "HEAD") === undefined)
      fail(`${base} is missing or not an ancestor of HEAD. Rebase onto it, or omit it.`)
    return git("rev-parse", base)
  }
  const head = git("rev-parse", "HEAD").trim()
  const shallow = () => git("rev-parse", "--is-shallow-repository").trim() === "true"
  // A shallow clone deepens HEAD too, fetched by sha; CI3 runs only pushed commits.
  const fetch = (...args) => {
    const refs = [...(shallow() ? [head] : []), `+refs/heads/${TARGET}:refs/remotes/${remote}`]
    if (tryGit("fetch", "--quiet", ...args, "origin", ...refs) === undefined)
      fail(`cannot fetch ${TARGET} from origin.`)
  }
  if (tryGit("rev-parse", "--verify", "--quiet", `${remote}^{commit}`) === undefined)
    fetch(...(shallow() ? ["--depth=1"] : []))
  for (let depth = 50; ; depth *= 2) {
    const found = tryGit("merge-base", "HEAD", remote)
    if (found !== undefined && found !== head) return found
    if (found === head) {
      if (tryGit("rev-parse", "--verify", "--quiet", "HEAD^") === undefined) fetch("--deepen=1")
      return git("rev-parse", "HEAD^")
    }
    if (!shallow() || depth > 25_600) fail(`HEAD and ${remote} share no history.`)
    fetch(`--deepen=${depth}`)
  }
}
const mergeBase = countFrom().trim()

const diff = git("diff", "-U0", "--diff-filter=AMRD", `${mergeBase}..HEAD`, "--", ...SCOPE)

// A mock specifier resolves to a repo path at its revision: the base for a removed line, HEAD for
// an added one. A removed mock's module maps through git's renames to where HEAD keeps it, commit by
// commit, so a pure move stays a move after a later commit rewrites the file.
const tree = (rev) => new Set(git("ls-tree", "-r", "--name-only", rev).split("\n"))
const baseFiles = tree(mergeBase)
const headFiles = tree("HEAD")
const renames = new Map()
for (const row of git("log", "--reverse", "-M", "--name-status", "--format=", `${mergeBase}..HEAD`)
  .split("\n")
  .filter((row) => row.startsWith("R"))) {
  const [from, to] = row.split("\t").slice(1)
  for (const [origin, moved] of renames) if (moved === from) renames.set(origin, to)
  if (!renames.has(from)) renames.set(from, to)
}
const EXT = ["", ".ts", ".tsx", ".js", ".mjs", "/index.ts", "/index.tsx"]
function resolveMock(spec, file, files) {
  if (!spec.startsWith(".")) return spec
  const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), spec))
  return EXT.map((ext) => target + ext).find((p) => files.has(p)) ?? target
}

const added = []
const removedLines = new Map()
const addedLines = new Map()
const linesOf = (map, key) => map.get(key) ?? map.set(key, new Set()).get(key)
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
    file = /\.(tsx?|m?js)$/.test(row) ? row.slice(4).replace(/^b\//, "") : null
  else if (row.startsWith("@@")) line = Number(/\+(\d+)/.exec(row)[1])
  else if (row.startsWith("-")) {
    linesOf(removedLines, oldFile).add(row.slice(1).trim())
    if (file) removed.push(row.slice(1))
  }
  else if (file && row.startsWith("+")) added.push({ file, line: line++, text: row.slice(1) })
}
flushRemoved()
for (const { file, text } of added) linesOf(addedLines, file).add(text.trim())

// A module took code from another when at least three substantial lines left one and reached it.
const moved = (from, to) => {
  const reached = addedLines.get(to)
  if (!reached) return false
  let shared = 0
  for (const text of removedLines.get(from) ?? [])
    if (text.length >= 20 && reached.has(text) && ++shared >= 3) return true
  return false
}
const baseOf = new Map([...renames].map(([from, to]) => [to, from]))
// Whether `target` took code from a module `file` already mocked at the base.
function tookMockedCode(file, target) {
  const before = baseOf.get(file) ?? file
  if (!baseFiles.has(before)) return false
  const text = git("show", `${mergeBase}:${before}`)
  return [...text.matchAll(/\bvi\.mock\(\s*["'`]([^"'`]+)["'`]/g)].some(([, spec]) =>
    moved(resolveMock(spec, before, baseFiles), target),
  )
}

const addedFiles = new Set(added.map(({ file }) => file))
const comments = new Map(
  [...readTree("HEAD", (f) => addedFiles.has(f))].map(([f, text]) => [f, commentsByLine(text, f)]),
)
const hits = []
for (const [i, { file, line, text }] of added.entries()) {
  const ignore = IGNORE.exec(text)
  if (ignore && !ignore[2]) hits.push(`${file}:${line} ignore-without-reason ${text.trim()}`)
  if (ignore) continue
  const next = added[i + 1]?.file === file ? added[i + 1].text : undefined
  for (const rule of RULES) {
    if (!rule.js && !/\.tsx?$/.test(file)) continue
    const texts = rule.comment ? (comments.get(file).get(line) ?? []) : [text]
    if (!rule.applies(file) || !texts.some((t) => rule.match.test(t))) continue
    if (!rule.edit?.(file, text, next)) hits.push(`${file}:${line} ${rule.name} ${text.trim()}`)
  }
}

// Layout (preamble "Layout"): a feature imports only features ranked below it, session/ imports no
// feature and nothing from app/, platform/ imports only platform/, no import joins two features
// into a cycle, and production code imports nothing from dev/ but dev/demoFlag.ts. Engine code
// (stores, selectors, transitions, tasks) stays out of ui/ and component folders, and a component on
// a lint list has its folder, copy file and CSS module.
const SRC = "packages/web-wallet/src"
const LAYOUT_BASELINE = "scripts/slice-check-layout-baseline.txt"
const PREAMBLE = "docs/proposals/web-wallet-refactor-preamble.md"
const order = /The order: (.*?)\. A slice/s.exec(readFileSync(PREAMBLE, "utf8"))?.[1]
if (!order) throw new Error(`slice-check: no "The order:" feature list in ${PREAMBLE}`)
const rank = new Map([...order.matchAll(/`(\w+)`/g)].map(([, name], i) => [name, i]))

const srcFiles = [...headFiles].filter(
  (f) => f.startsWith(`${SRC}/`) && /\.tsx?$/.test(f) && !f.endsWith(".d.ts"),
)
const contents = readTree("HEAD", (f) => srcFiles.includes(f))
const areaOf = (file) => {
  const parts = path.posix.relative(SRC, file).split("/")
  if (parts[0] === "features" && parts.length > 2) return `features/${parts[1]}`
  return parts.length === 1 ? "(root)" : parts[0]
}
const featureOf = (area) => (area.startsWith("features/") ? area.slice(9) : undefined)
const IMPORT =
  /(?:import|export)\s[^'"]*?from\s*["'](\.[^"']+)["']|import\(\s*["'](\.[^"']+)["']\s*\)|import\s+["'](\.[^"']+)["']/g
const layout = new Set()
const featureEdges = new Map()
const unranked = new Set()
for (const [file, text] of contents) {
  const from = areaOf(file)
  for (const m of text.matchAll(IMPORT)) {
    const target = resolveMock(m[1] ?? m[2] ?? m[3], file, headFiles)
    if (!target.startsWith(`${SRC}/`)) continue
    const to = areaOf(target)
    if (from === to) continue
    const edge = `${path.posix.relative(SRC, file)} -> ${path.posix.relative(SRC, target)}`
    const [a, b] = [featureOf(from), featureOf(to)]
    for (const name of [a, b]) if (name && !rank.has(name)) unranked.add(name)
    if (a && b && rank.has(a) && rank.has(b)) {
      if (rank.get(b) > rank.get(a)) layout.add(`rank ${edge}`)
      if (!featureEdges.has(a)) featureEdges.set(a, new Set())
      featureEdges.get(a).add(b)
    }
    if (from === "session" && (b || to === "app")) layout.add(`session ${edge}`)
    if (from === "platform") layout.add(`platform ${edge}`)
    if (to === "dev" && !target.endsWith("/dev/demoFlag.ts")) layout.add(`dev ${edge}`)
  }
}

// Tarjan's strongly connected components over the feature graph: an edge inside one is a cycle.
const component = new Map()
{
  let index = 0
  const stack = []
  const meta = new Map()
  const visit = (v) => {
    meta.set(v, { index, low: index, onStack: true })
    index++
    stack.push(v)
    for (const w of featureEdges.get(v) ?? []) {
      if (!meta.has(w)) {
        visit(w)
        meta.get(v).low = Math.min(meta.get(v).low, meta.get(w).low)
      } else if (meta.get(w).onStack) meta.get(v).low = Math.min(meta.get(v).low, meta.get(w).index)
    }
    if (meta.get(v).low !== meta.get(v).index) return
    for (let w; w !== v; ) {
      w = stack.pop()
      meta.get(w).onStack = false
      component.set(w, v)
    }
  }
  for (const v of featureEdges.keys()) if (!meta.has(v)) visit(v)
}
for (const [a, targets] of featureEdges)
  for (const b of targets)
    if (component.get(a) === component.get(b)) layout.add(`cycle features/${a} -> features/${b}`)

// A component folder is `Foo/` holding `Foo.tsx`; a file under one, at any depth, is view code. A
// screen flow (`fooFlow.ts`, `fooTransition.ts`) sits beside the screen that runs it through
// useScreenFlow, with its state in a memoryStore and one transition (rewrite plan §4.4).
const inComponentFolder = (file) => {
  for (let dir = path.posix.dirname(file); dir.startsWith(`${SRC}/`); dir = path.posix.dirname(dir))
    if (headFiles.has(`${dir}/${path.posix.basename(dir)}.tsx`)) return dir
  return undefined
}
const call = (names) => new RegExp(`\\b(${names})\\s*(<[^()]*>)?\\s*\\(`)
const STORES = call("persistentStore|derived|legacyStore|task")
const MEMORY = call("memoryStore")
const SELECTORS = /export (function|const) select[A-Z]\w*\b/
const TRANSITIONS = /export (function|const) \w+Transition\b/
for (const [file, text] of contents) {
  const folder = inComponentFolder(file)
  if (!file.startsWith(`${SRC}/ui/`) && !folder) continue
  const screen = folder && contents.get(`${folder}/${path.posix.basename(folder)}.tsx`)
  const screenFlow = /(Flow|Transition)\.ts$/.test(file) && screen?.includes("useScreenFlow")
  const own = screenFlow ? false : MEMORY.test(text) || TRANSITIONS.test(text)
  if (own || STORES.test(text) || SELECTORS.test(text))
    layout.add(`engine ${path.posix.relative(SRC, file)}`)
}

// Each component a lint list names, by path or by glob, has its folder and copy file, and a CSS
// module when it has styles of its own: it imports a CSS module, or one of its class names appears in
// no other file. A component styled only by shared sheets needs none.
const LINT_CONFIG = "packages/web-wallet/eslint.config.mjs"
const globToRegExp = (glob) =>
  new RegExp(
    `^${glob
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*\*\//g, "\0")
      .replace(/\*/g, "[^/]*")
      .replace(/\0/g, "(?:.*/)?")}$`,
  )
// Only the lint lists; the exemption options name code that is not migrated.
const lintLists = [
  ...readFileSync(LINT_CONFIG, "utf8").matchAll(/^\s*(?:engine|react|views|tests): \[([^\]]*)\]/gm),
]
  .map(([, list]) => list)
  .join("\n")
const lintGlobs = [...lintLists.matchAll(/"(src\/[^"]+)"/g)].map(([, glob]) =>
  globToRegExp(`packages/web-wallet/${glob}`),
)
const linted = srcFiles.filter((f) => f.endsWith(".tsx") && lintGlobs.some((glob) => glob.test(f)))
const classUsers = classUsersOf(contents.values())
for (const file of linted) {
  const name = path.posix.basename(file, ".tsx")
  const dir = path.posix.dirname(file)
  const where = path.posix.relative(SRC, file)
  if (path.posix.basename(dir) !== name) layout.add(`folder ${where} no-folder`)
  if (!headFiles.has(`${dir}/${name}.copy.ts`)) layout.add(`folder ${where} no-copy`)
  if (!headFiles.has(`${dir}/${name}.module.css`) && hasOwnStyles(contents.get(file), classUsers))
    layout.add(`folder ${where} no-css`)
}

// A baseline line is an entry, then optionally `  # <owning issue>`, which a rewrite keeps. Returns
// the entries the baseline does not list. With `prune`, a rewrite only drops the lines whose entry
// no longer occurs, so a new entry stays a hit until someone lists it with its owner.
function unlisted(file, entries, write, flag, prune = false) {
  const owners = new Map(
    readFileSync(file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((row) => row.split("  # ")),
  )
  const listed = new Set(owners.keys())
  const kept = new Set([...listed].filter((entry) => entries.has(entry)))
  const baseline = !write ? listed : prune ? kept : entries
  if (write)
    writeFileSync(
      file,
      [...baseline]
        .sort()
        .map((entry) => (owners.get(entry) ? `${entry}  # ${owners.get(entry)}` : entry))
        .join("\n") + "\n",
    )
  const gone = [...baseline].filter((entry) => !entries.has(entry)).length
  if (gone > 0)
    console.log(`slice-check: ${gone} entries in ${file} no longer occur; prune them with ${flag}`)
  return [...entries].sort().filter((entry) => !baseline.has(entry))
}

for (const name of unranked) hits.push(`${SRC}/features/${name} layout-unranked not in ${PREAMBLE}`)
const layoutFlag = "--write-layout-baseline"
for (const entry of unlisted(LAYOUT_BASELINE, layout, writeLayoutBaseline, layoutFlag))
  hits.push(`${SRC} layout-${entry}`)

// Storage (preamble "Lint and format"): each legacy store channel (storeMap.mjs) and each direct
// use of browser storage outside platform storage, storage migrations and dev/ is an entry, which
// fails unless the store baseline lists it. A storage migration states its removal condition.
const STORE_BASELINE = "scripts/store-map-baseline.txt"
const storage = new Set()
for (const [file, text] of readTree("HEAD", isWalletSource)) {
  for (const channel of [...storeChannels(file, text), ...directUses(file, text)])
    storage.add(`storage ${file} ${channel}`)
  if (lacksRemovalCondition(file, text)) hits.push(`${file} storage-migration-without-remove-when`)
}
const storeFlag = "--write-store-baseline"
for (const entry of unlisted(STORE_BASELINE, storage, writeStoreBaseline, storeFlag, true))
  hits.push(entry)

// Reads of the current session: wallet code that calls `openedSession.get()` outside React gets
// whichever session is current, not the one it runs in. Tests may read it to see which is current.
for (const [file, text] of readTree("HEAD", (f) =>
  /^packages\/web-wallet\/(src|scripts)\/.*\.tsx?$/.test(f),
)) {
  const n = sessionCalls(text)
  if (n > 0) hits.push(`${file} session-accessor ${n} reads of the current session`)
}

// Debt disables (preamble "Lint and format"): each `eslint-disable… <rules> -- ZKM-<n>` comment
// counts once per rule for each issue it names, and no issue's count may rise over the merge base.
// A base whose lint config has no tagged-disable rule predates the tags, so the counts only print.
const DISABLE_SCOPE = /^packages\/(core|sdk|front-core|passkey-web|web-wallet|backend\/[\w-]+)\/(src|test)\//
const tagCounts = (rev) => {
  const counts = new Map()
  const sources = readTree(rev, (f) => DISABLE_SCOPE.test(f) && /\.(tsx?|m?js)$/.test(f))
  for (const [file, text] of sources) {
    if (!text.includes("eslint-disable")) continue
    for (const comment of [...commentsByLine(text, file).values()].flat())
      for (const [, rules, tags] of comment.matchAll(/eslint-disable[\w-]*(.*?)\s--+\s(.*)/g))
        for (const [issue] of tags.matchAll(/ZKM-\d+/g))
          counts.set(issue, (counts.get(issue) ?? 0) + Math.max(1, rules.split(",").length))
  }
  return counts
}
const tagged = git("show", `${mergeBase}:packages/lint-config/index.mjs`).includes("tagged-disable")
const [before, after] = [tagCounts(mergeBase), tagCounts("HEAD")]
for (const issue of [...new Set([...before.keys(), ...after.keys()])].sort()) {
  const [was, now] = [before.get(issue) ?? 0, after.get(issue) ?? 0]
  console.log(`slice-check: debt disables ${issue} ${was} -> ${now}`)
  if (tagged && now > was) hits.push(`debt-disables ${issue} rose from ${was} to ${now}`)
}

for (const hit of hits) console.log(hit)
console.log(hits.length === 0 ? "slice-check: no hits" : `slice-check: ${hits.length} hit(s)`)
process.exit(hits.length === 0 ? 0 : 1)
