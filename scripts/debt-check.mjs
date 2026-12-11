#!/usr/bin/env node
// Checks the lines a refactor slice adds against the wallet rules that lint does not cover (the
// checks table in internal-docs/proposals/web-wallet-refactor-preamble.md), and the test files a
// change adds or grows in any package against the length cap (testSize.mjs). Usage:
//   node scripts/debt-check.mjs [base] [--write-layout-baseline]
// A line ending in `// debt-check-ignore: <reason>` is skipped; an ignore with no reason is a hit.
// The lines count from the merge base with the target branch, main unless CI3 names another
// (see countFrom).
// The layout check reads the web wallet's and wallet-features' imports at HEAD and fails on each one
// the baseline does not list; `--write-layout-baseline` rewrites the baseline from HEAD.
import { execFileSync } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { changesIn, ratchetCounts, rises } from "./debtTags.mjs"
import { addedTo, layoutFolders } from "./debt-check-layout.mjs"
import { classUsersOf, hasOwnStyles } from "./debt-check-styles.mjs"
import { readTree } from "./storeMap.mjs"
import { countLines, MAX_TEST_LINES, oversizedTests } from "./testSize.mjs"

const NAME = "debt-check"
// Paths are the repository's, wherever the caller runs.
process.chdir(execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim())

const writeLayoutBaseline = process.argv.includes("--write-layout-baseline")
// The branch a PR targets, or the pushed branch (CI3's TARGET_BRANCH).
const TARGET = process.env.TARGET_BRANCH || "main"
const remote = `origin/${TARGET}`
const base = process.argv.slice(2).find((arg) => !arg.startsWith("--")) ?? remote
const SCOPE = [
  "packages/web-wallet",
  "packages/front-core",
  "packages/passkey-web",
  "packages/wallet-features",
]

const isTest = (f) => /\/(test|e2e)\/|\.(test|spec)\.tsx?$/.test(f)
const isComponent = (f) => !isTest(f) && f.endsWith(".tsx")
const globToRegExp = (glob) =>
  new RegExp(
    `^${glob
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*\*\//g, "\0")
      .replace(/\*/g, "[^/]*")
      .replace(/\0/g, "(?:.*/)?")}$`,
  )
// Each package's lint lists, by name, as repo-path patterns; the exemption options name code that
// is not migrated.
const LISTS = SCOPE.flatMap((pkg) =>
  [
    ...readFileSync(`${pkg}/eslint.config.mjs`, "utf8").matchAll(
      /^\s*(engine|react|views|tests): \[([^\]]*)\]/gm,
    ),
  ].flatMap(([, list, globs]) =>
    [...globs.matchAll(/"([^"]+)"/g)].map(([, glob]) => ({ list, glob: globToRegExp(`${pkg}/${glob}`) })),
  ),
)
// Whether one of these lint lists names the file, so lint checks all of it.
const onList = (f, lists) => LISTS.some(({ list, glob }) => lists.includes(list) && glob.test(f))
const SOURCE_LISTS = ["engine", "react", "views"]
// The module a vi.mock names; a call Prettier wrapped names it on the next line.
const SPEC = /^\s*["'`]([^"'`]+)["'`]/
const mockSpec = (text, next) => {
  const call = /\bvi\.mock\(\s*(.*)$/.exec(text)?.[1]
  if (call === undefined) return undefined
  return SPEC.exec(call)?.[1] ?? (call.trim() === "" ? SPEC.exec(next ?? "")?.[1] : undefined)
}

// A hit names its rule, then says what is wrong and how to fix it, with the guideline behind it.
const GUIDE = "internal-docs/conventions/wallet-architecture.md"
const why = (fix, heading) => (heading ? `${fix} (${GUIDE}, "${heading}").` : `${fix}.`)
// User-facing text in a component: JSX text, or a title/label/placeholder/aria-label/alt literal.
const JSX_TEXT = /(?<![=-])>\s*[A-Za-z][^<{}]*<[/A-Za-z]/
const JSX_ATTR = /\b(title|label|placeholder|aria-label|alt)="[^"]*[A-Za-z]/
const holdsText = (text) =>
  text.split("\n").some((line) => JSX_TEXT.test(line) || JSX_ATTR.test(line))

const RULES = [
  // Outside the lint lists, which check whole files.
  {
    name: "throw-error",
    why: why("Throw a WalletError with a code from the closed set, not new Error(...)", "Error handling"),
    applies: (f) => !isTest(f) && !onList(f, SOURCE_LISTS),
    match: /\bthrow new Error\(/,
  },
  {
    name: "jsx-text",
    why: why(
      "Move this text into the feature's copy file in wallet-features, or into a part's or shell view's Foo.copy.ts, and render it from there",
      "Component structure",
    ),
    applies: (f) => isComponent(f) && !onList(f, ["views"]),
    match: JSX_TEXT,
  },
  {
    name: "jsx-attr-literal",
    why: why(
      "Move this attribute's text into the feature's copy file in wallet-features, or into a part's or shell view's Foo.copy.ts",
      "Component structure",
    ),
    applies: (f) => isComponent(f) && !onList(f, ["views"]),
    match: JSX_ATTR,
  },
  {
    name: "copy-assertion",
    why: why("Assert through the constant or error code that owns this copy, not a literal", "Testing strategy"),
    applies: isTest,
    match:
      /(toThrow|toBe|toEqual|toContain|toMatch|toHaveTextContent)\(\s*["'`][^"'`]*\s[^"'`]*["'`]/,
  },
  // An edit to a mock the base already had is not a new one: the same module, where git moved it,
  // or a module that took code from one the test already mocked.
  {
    name: "vi-mock",
    why: why("Pass an in-memory fake of the module's public interface instead of mocking it", "Testing strategy"),
    applies: isTest,
    match: /\bvi\.mock\(/,
    edit: (f, text, next) => {
      const spec = mockSpec(text, next)
      if (spec === undefined) return false
      const target = resolveMock(spec, f, headFiles)
      return removedMocks.has(`${f} ${target}`) || tookMockedCode(f, target)
    },
  },
]
const IGNORE = new RegExp(String.raw`//\s*${NAME}-ignore\b(:\s*(\S.*))?`)

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28 })
const tryGit = (...args) => {
  try {
    return git(...args).trim()
  } catch {
    return undefined
  }
}
const fail = (message) => {
  console.error(`${NAME}: ${message}`)
  process.exit(2)
}

// The commit the slice's lines are counted from. An explicit base must be an ancestor of HEAD, since
// one that moved since HEAD left it would count its old commits as HEAD's. The default is the merge
// base with the target branch, or HEAD's parent when HEAD is on it. A shallow clone (CI3's) fetches
// the branch and deepens until the merge base is there.
function countFrom() {
  if (base !== remote) {
    if (tryGit("merge-base", "--is-ancestor", base, "HEAD") === undefined)
      fail(`${base} is missing or is not an ancestor of HEAD. Rebase onto it, or run without a base.`)
    return git("rev-parse", base)
  }
  const head = git("rev-parse", "HEAD").trim()
  const shallow = () => git("rev-parse", "--is-shallow-repository").trim() === "true"
  // A shallow clone deepens HEAD too, fetched by sha; CI3 runs only pushed commits.
  const fetch = (...args) => {
    const refs = [...(shallow() ? [head] : []), `+refs/heads/${TARGET}:refs/remotes/${remote}`]
    if (tryGit("fetch", "--quiet", ...args, "origin", ...refs) === undefined)
      fail(`Cannot fetch ${TARGET} from origin. Check the remote and the network, then run again.`)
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
    if (!shallow() || depth > 25_600)
      fail(`HEAD and ${remote} share no history. Pass a base commit that HEAD descends from.`)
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

const hits = []
// `where slug: why`, then the offending line when there is one.
const hit = (where, slug, reason, text) =>
  hits.push(`${where} ${slug}: ${reason}${text === undefined ? "" : `\n    ${text.trim()}`}`)
const NO_REASON = why(`Say why this line is exempt, after "// ${NAME}-ignore:"`)
// A line in a hunk that changes only comments or layout, such as a Prettier reflow, is not new code.
const changed = changesIn(diff)
for (const [i, { file, line, text }] of added.entries()) {
  const ignore = IGNORE.exec(text)
  if (ignore && !ignore[2]) hit(`${file}:${line}`, "ignore-without-reason", NO_REASON, text)
  if (ignore || !changed.code(file, line)) continue
  const next = added[i + 1]?.file === file ? added[i + 1].text : undefined
  for (const rule of RULES) {
    if (!/\.tsx?$/.test(file) || !rule.applies(file) || !rule.match.test(text)) continue
    if (!rule.edit?.(file, text, next)) hit(`${file}:${line}`, rule.name, rule.why, text)
  }
}

// Layout (preamble "Layout"): a feature imports only features ranked below it, session/ imports no
// feature and nothing from app/, platform/ imports only platform/, no import joins two features
// into a cycle, and production code imports nothing from dev/ but dev/demoFlag.ts. Every source
// file sits in one of the Layout block's top-level folders, and under ui/ in a feature's folder,
// ui/parts/ or ui/shell/. Stores, Selectors, Transitions and Tasks stay out of ui/ and component
// folders, in the engine or in their feature's wallet-features folder, and a component on a lint
// list has its folder, copy file and CSS module. wallet-features holds each feature's code but its
// views, one folder each (`src/<x>/` for `ui/<x>/`, and `src/flows/<x>/` for its flows, Tasks and
// hooks until the split its README describes ends): they join the same ranked graph, and nothing
// in wallet-features imports web-wallet.
const SRC = "packages/web-wallet/src"
const FEATURES = "packages/wallet-features/src"
const FEATURES_PACKAGE = "@obsidion/wallet-features/"
const WEB_WALLET = /^(@obsidion\/web-wallet(\/|$)|packages\/web-wallet\/)/
const LAYOUT_BASELINE = `scripts/${NAME}-layout-baseline.txt`
const PREAMBLE = "internal-docs/proposals/web-wallet-refactor-preamble.md"
const preamble = readFileSync(PREAMBLE, "utf8")
const order = /The order: (.*?)\. A slice/s.exec(preamble)?.[1]
if (!order) throw new Error(`${NAME}: no "The order:" feature list in ${PREAMBLE}`)
const rank = new Map([...order.matchAll(/`(\w+)`/g)].map(([, name], i) => [name, i]))

const isSource = (f, dir) => f.startsWith(`${dir}/`) && /\.tsx?$/.test(f) && !f.endsWith(".d.ts")
const srcFiles = [...headFiles].filter((f) => isSource(f, SRC))
const contents = readTree("HEAD", (f) => srcFiles.includes(f))
const featureContents = readTree("HEAD", (f) => isSource(f, FEATURES))
// The ui/ folders that hold no feature: the presentational parts and the page-level views.
const UI_SHARED = new Set(["parts", "shell"])
const areaOf = (file) => {
  if (file.startsWith(`${FEATURES}/`)) {
    const parts = path.posix.relative(FEATURES, file).split("/")
    if (parts[0] === "flows") parts.shift()
    return parts.length === 1 ? "wallet-features" : `features/${parts[0]}`
  }
  const parts = path.posix.relative(SRC, file).split("/")
  if (parts[0] === "ui" && parts.length > 2 && !UI_SHARED.has(parts[1])) return `features/${parts[1]}`
  return parts.length === 1 ? "(root)" : parts[0]
}
const featureOf = (area) => (area.startsWith("features/") ? area.slice(9) : undefined)
const folderOf = (file) =>
  file.startsWith(`${FEATURES}/`)
    ? `${FEATURES}/${featureOf(areaOf(file))}`
    : `${SRC}/${areaOf(file)}`
// A web-wallet file by its path under src/, a wallet-features file by its repository path.
const where = (file) => (file.startsWith(`${SRC}/`) ? path.posix.relative(SRC, file) : file)
// An import() of a template literal with no expression names its module as a string does.
const IMPORT =
  /(?:import|export)\s[^'"]*?from\s*["']([^"']+)["']|import\(\s*(?:["']([^"']+)["']|`([^`$]+)`)\s*\)|import\s+["']([^"']+)["']/g
const layout = new Set()
const folders = layoutFolders(preamble)
for (const file of srcFiles) {
  const where = path.posix.relative(SRC, file)
  const [top, ...rest] = where.split("/")
  if (!folders.has(top) || rest.length < (top === "ui" ? 2 : 1)) layout.add(`outside ${where}`)
}
const featureEdges = new Map()
const unranked = new Set()
for (const [file, text] of [...contents, ...featureContents]) {
  const from = areaOf(file)
  const own = featureOf(from)
  if (own && !rank.has(own)) unranked.add(folderOf(file))
  for (const m of text.matchAll(IMPORT)) {
    const spec = m[1] ?? m[2] ?? m[3] ?? m[4]
    const target = spec.startsWith(FEATURES_PACKAGE)
      ? `${FEATURES}/${spec.slice(FEATURES_PACKAGE.length)}.ts`
      : resolveMock(spec, file, headFiles)
    if (file.startsWith(`${FEATURES}/`) && WEB_WALLET.test(target)) {
      layout.add(`upward ${file} -> ${target}`)
      continue
    }
    if (!target.startsWith(`${SRC}/`) && !target.startsWith(`${FEATURES}/`)) continue
    const to = areaOf(target)
    if (from === to) continue
    const edge = `${where(file)} -> ${where(target)}`
    const [a, b] = [featureOf(from), featureOf(to)]
    if (b && !rank.has(b)) unranked.add(folderOf(target))
    if (a && b && rank.has(a) && rank.has(b)) {
      if (rank.get(b) > rank.get(a)) layout.add(`rank ${edge}`)
      if (!featureEdges.has(a)) featureEdges.set(a, new Set())
      featureEdges.get(a).add(b)
    }
    if (from === "session" && (b || to === "app")) layout.add(`session ${edge}`)
    if (from === "platform" && target.startsWith(`${SRC}/`)) layout.add(`platform ${edge}`)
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

// A component folder is `Foo/` holding `Foo.tsx`; a file under one, at any depth, is view code.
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
  if (MEMORY.test(text) || TRANSITIONS.test(text) || STORES.test(text) || SELECTORS.test(text))
    layout.add(`logic ${path.posix.relative(SRC, file)}`)
}

// Each component a lint list names, by path or by glob, has its folder, a copy file when it sits in
// ui/parts/ or ui/shell/ and holds text of its own, and a CSS module when it has styles of its own:
// it imports a CSS module, or one of its class names appears in no other file. A component styled
// only by shared sheets, or whose text all comes from a shared copy file, needs none. A feature's
// view takes its words from the feature's copy file in wallet-features.
const linted = srcFiles.filter(
  (f) => f.endsWith(".tsx") && onList(f, [...SOURCE_LISTS, "tests"]),
)
const classUsers = classUsersOf(contents.values())
for (const file of linted) {
  const name = path.posix.basename(file, ".tsx")
  const dir = path.posix.dirname(file)
  const where = path.posix.relative(SRC, file)
  if (path.posix.basename(dir) !== name) layout.add(`folder ${where} no-folder`)
  const ownsCopy = where.startsWith("ui/") && UI_SHARED.has(where.split("/")[1])
  if (ownsCopy && !headFiles.has(`${dir}/${name}.copy.ts`) && holdsText(contents.get(file) ?? ""))
    layout.add(`folder ${where} no-copy`)
  if (!headFiles.has(`${dir}/${name}.module.css`) && hasOwnStyles(contents.get(file), classUsers))
    layout.add(`folder ${where} no-css`)
}

// A baseline line is an entry, then optionally `  # <owning issue>`, which a rewrite keeps. Returns
// the entries the baseline does not list.
function unlisted(file, entries, write, flag) {
  const owners = new Map(
    readFileSync(file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((row) => row.split("  # ")),
  )
  const listed = new Set(owners.keys())
  const baseline = write ? entries : listed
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
    console.log(`${NAME}: ${gone} entries in ${file} no longer occur. Prune them with ${flag}.`)
  return [...entries].sort().filter((entry) => !baseline.has(entry))
}

// Why each kind of layout entry fails; a folder entry's kind is its last word.
const STRUCTURE = "Repository structure"
const LAYOUT_WHY = {
  rank: why("Move the imported code into a feature ranked below the importer", STRUCTURE),
  session: why("Move the code session/ needs into session/, or have app/ pass it in", STRUCTURE),
  platform: why("Move the code platform/ needs into platform/, or have its caller pass it in", STRUCTURE),
  dev: why("Move the imported code out of dev/, since production imports only dev/demoFlag.ts", STRUCTURE),
  cycle: why("Move the code both features share into the lower-ranked one", STRUCTURE),
  upward: why("Move the code wallet-features needs out of web-wallet, into wallet-features or below it", STRUCTURE),
  outside: why(
    `Move the file into one of the preamble's Layout folders: ${[...folders]
      .map((name) => (name === "ui" ? "ui/<x>/, ui/parts/, ui/shell/" : `${name}/`))
      .join(", ")}`,
    STRUCTURE,
  ),
  logic: why(
    "Move this store, selector, transition or task out of ui/ and component folders, into the engine or its feature in wallet-features",
    "Component structure",
  ),
  "no-folder": why("Move the component into a folder named after it", "Component structure"),
  "no-copy": why("Move the component's text into a Foo.copy.ts beside it", "Component structure"),
  "no-css": why("Move the component's own styles into a Foo.module.css beside it", "Component structure"),
}
const UNRANKED = why(`Add the feature to "The order:" in ${PREAMBLE}, or move its code into a ranked feature`)
for (const folder of unranked) hit(folder, "layout-unranked", UNRANKED)
const layoutFlag = "--write-layout-baseline"
for (const entry of unlisted(LAYOUT_BASELINE, layout, writeLayoutBaseline, layoutFlag)) {
  const words = entry.split(" ")
  const kind = words[0] === "folder" ? words.at(-1) : words[0]
  hit(kind === "upward" ? FEATURES : SRC, `layout-${entry}`, LAYOUT_WHY[kind])
}

// A folder in CLOSED takes no new file, added or moved in from outside it: front-core's older
// generation of services, which ZKM-1989 moves onto the engine.
const CLOSED = ["packages/front-core/src/core/services/"]
const CLOSED_WHY = why("Build this on the engine in src/engine/, since this folder takes no new file", "The engine")
const nameStatus = git("diff", "--name-status", "-M", `${mergeBase}..HEAD`, "--", "packages/front-core/src")
for (const file of addedTo(CLOSED, nameStatus.split("\n"))) hit(file, "closed-folder", CLOSED_WHY)

// Test files, in every package, stay under the length cap; one already over it may only shrink.
const testRows = git("diff", "--name-status", "-M", `${mergeBase}..HEAD`, "--", "packages")
  .split("\n")
  .filter(Boolean)
const linesAt = (rev) => (file) => countLines(git("show", `${rev}:${file}`))
for (const { file, now, was } of oversizedTests(testRows, linesAt(mergeBase), linesAt("HEAD"))) {
  const grew = was > MAX_TEST_LINES ? `, up from ${was},` : ""
  const fix = `Split this test file or cut tests: it has ${now} lines${grew} and the cap is ${MAX_TEST_LINES}`
  hit(file, "test-size", why(fix))
}

// Debt disables (preamble "Lint and format"): each `eslint-disable… <rules> -- ZKM-<n>` comment
// counts once per rule for each issue it names, and no issue's count may rise over the merge base.
// A tag the change adds over a line whose code the base already had is old debt made visible, and
// does not count; a tag the base had there counts on both sides (debtTags.mjs). A base whose lint config has no tagged-disable rule predates the tags, so
// the counts only print.
const DISABLE_SCOPE =
  /^packages\/(core|sdk|front-core|passkey-web|wallet-features|web-wallet|backend\/[\w-]+)\/(src|test)\//
const disableSources = (rev) =>
  readTree(rev, (f) => DISABLE_SCOPE.test(f) && /\.(tsx?|m?js)$/.test(f))
const changes = changesIn(git("diff", "-U0", "-M", `${mergeBase}..HEAD`, "--", "packages"))
const { before, after, total } = ratchetCounts(disableSources(mergeBase), disableSources("HEAD"), changes)
for (const issue of [...new Set([...before.keys(), ...after.keys()])].sort())
  console.log(
    `${NAME}: ${issue} tagged disables: ${before.get(issue) ?? 0} at the base, ${after.get(issue) ?? 0} at HEAD`,
  )
const tagged = git("show", `${mergeBase}:packages/lint-config/index.mjs`).includes("tagged-disable")
if (tagged)
  for (const [issue, was, now] of rises(before, after))
    hit(
      `debt-disables ${issue}`,
      `rose from ${was} to ${now}`,
      why("Fix the code the new disables silence, so the count does not rise", "Removing debt"),
    )

// A slice's debt number (preamble "Slice scope and size"): its tagged disables plus layout entries.
const entries = (text) => (text ?? "").split("\n").filter(Boolean).length
const atBase = [
  [...before.values()].reduce((a, b) => a + b, 0),
  entries(tryGit("show", `${mergeBase}:${LAYOUT_BASELINE}`)),
]
const atHead = [total, entries(readFileSync(LAYOUT_BASELINE, "utf8"))]
const debt = ([tags, layout]) => `${tags + layout} (${tags} tagged disables, ${layout} layout entries)`
console.log(`${NAME}: debt ${debt(atBase)} at the base, ${debt(atHead)} at HEAD`)

for (const line of hits) console.log(line)
console.log(
  hits.length === 0 ? `${NAME}: no hits.` : `${NAME}: ${hits.length} hit(s). Each one says what to fix.`,
)
process.exit(hits.length === 0 ? 0 : 1)
