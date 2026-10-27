// Runs a bugfix PR's new or edited unit tests against the unfixed code. A new test that passes there
// proves nothing about the fix. Mode and the packages too costly to build live in .github/test-ratchets.json.
//
// Usage: node .github/scripts/fail-first.mjs <base> <head>
// The working tree is set to <head>'s version of every changed file, then to <base>'s version of the
// non-test files, and restored at the end.
import { execFileSync, spawnSync } from "node:child_process"
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  mkdirSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import {
  annotate,
  changedFiles,
  git,
  isTestSupport,
  packageFor,
  testKind,
  workspacePackages,
} from "./test-files.mjs"

export const runnerFor = (pkg) => {
  if (/\bvitest\b/.test(pkg.test)) return "vitest"
  if (/\bnode\b[^&|;]*--test\b/.test(pkg.test)) return "node"
  return null
}

/** Added or edited test files to run, and the rest with the reason each is skipped. */
export const selectTests = (changes, packages) => {
  const run = []
  const skipped = []
  for (const { status, path } of changes) {
    const kind = testKind(path)
    if (!kind || status === "D") continue
    if (kind !== "unit") {
      skipped.push({ path, reason: `${kind} test` })
      continue
    }
    const pkg = packageFor(path, packages)
    const runner = pkg && runnerFor(pkg)
    if (!runner)
      skipped.push({
        path,
        reason: pkg ? `${pkg.name} has no Vitest or node --test suite` : "outside a package",
      })
    else run.push({ path, pkg, runner })
  }
  return { run, skipped }
}

const isHeavy = (name, heavy) =>
  heavy.some((h) => (h.endsWith("/*") ? name.startsWith(h.slice(0, -1)) : name === h))

/** The dependencies of `targets` that build without a heavy package anywhere below them. */
export const cheapBuildSet = (targets, packages, heavy) => {
  const byName = new Map(packages.map((p) => [p.name, p]))
  const reachesHeavy = new Map()
  const heavyBelow = (name, seen = new Set()) => {
    if (reachesHeavy.has(name)) return reachesHeavy.get(name)
    if (seen.has(name)) return false
    seen.add(name)
    const result =
      isHeavy(name, heavy) || (byName.get(name)?.deps ?? []).some((d) => heavyBelow(d, seen))
    reachesHeavy.set(name, result)
    return result
  }
  const closure = new Set()
  const visit = (name) => {
    for (const dep of byName.get(name)?.deps ?? []) {
      if (closure.has(dep) || heavyBelow(dep)) continue
      closure.add(dep)
      visit(dep)
    }
  }
  targets.forEach(visit)
  return [...closure].filter((name) => byName.get(name)?.build).sort()
}

const TITLE_RE = /(?<![\w.$])(?:it|test)(?:\.\w+)*\s*\(\s*(["'`])((?:\\.|(?!\1).)*)\1/

/** Test titles with their line ranges; a range runs to the next test's first line. */
export const testTitles = (source) => {
  const lines = source.split("\n")
  const found = []
  lines.forEach((line, i) => {
    const m = TITLE_RE.exec(line)
    if (m) found.push({ title: m[2], start: i + 1 })
  })
  return found.map((t, i) => ({ ...t, end: (found[i + 1]?.start ?? lines.length + 1) - 1 }))
}

/** Head-side line numbers that a `git diff -U0` adds. */
export const addedLineNumbers = (diff) => {
  const numbers = new Set()
  for (const m of diff.matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(m[1])
    const count = m[2] === undefined ? 1 : Number(m[2])
    for (let n = start; n < start + count; n++) numbers.add(n)
  }
  return numbers
}

/** Tests the PR adds (a title the base lacks) or edits (an added line inside an existing test). */
export const prTests = (baseSource, headSource, added) => {
  const baseTitles = new Set(testTitles(baseSource).map((t) => t.title))
  return testTitles(headSource)
    .map((t) => ({
      title: t.title,
      change: baseTitles.has(t.title) ? "edited" : "added",
      start: t.start,
      end: t.end,
    }))
    .filter((t) => t.change === "added" || [...added].some((n) => n >= t.start && n <= t.end))
}

const unescapeXml = (s) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")

/** JUnit XML from Vitest or node --test as [{ name, file, status }]. */
export const parseJunit = (xml) => {
  const cases = []
  for (const m of xml.matchAll(/<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const attr = (k) => {
      const v = new RegExp(`\\b${k}="([^"]*)"`).exec(m[1])
      return v ? unescapeXml(v[1]) : ""
    }
    const body = m[3] ?? ""
    const status = /<(failure|error)\b/.test(body)
      ? "failed"
      : /<skipped\b/.test(body)
      ? "skipped"
      : "passed"
    const message = unescapeXml(
      /<(?:failure|error)\b[^>]*\bmessage="([^"]*)"/.exec(body)?.[1] ?? "",
    )
    cases.push({ name: attr("name"), file: attr("file") || attr("classname"), status, message })
  }
  return cases
}

/** The cases one test file reported. Vitest names files relative to the package, node --test absolutely. */
export const casesForFile = (cases, path, pkgDir, root) =>
  cases.filter((c) =>
    c.file.startsWith("/") ? c.file === join(root, path) : c.file === relative(pkgDir, path),
  )

/** Why a file did not load: no results, or one failure named after the file itself. */
export const loadError = (cases, path) => {
  if (cases.length === 0) return "reported no tests"
  const [only] = cases
  const base = path.split("/").pop()
  if (cases.length === 1 && only.status === "failed" && only.name.split("/").pop() === base)
    return only.message.split("\n")[0] || "failed to load"
  return null
}

/** A title literal as a matcher; `${...}` and printf placeholders match any text. */
const titleMatcher = (title) => {
  const parts = title.split(/\$\{[^}]*\}|%[sdifjoO#%]|\$\w+/)
  const body = parts.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")
  return new RegExp(`(^|\\s>\\s)${body}$`)
}

/** Results for a PR test: "passed" only when every matching case passed. */
export const statusOf = (title, cases) => {
  const re = titleMatcher(title)
  const matching = cases.filter((c) => re.test(c.name))
  if (matching.length === 0) return "missing"
  if (matching.some((c) => c.status === "failed")) return "failed"
  return matching.every((c) => c.status === "skipped") ? "skipped" : "passed"
}

/** The verdict for one PR test from its status on the PR code and on the base code. */
export const verdict = (head, base) => {
  if (head !== "passed") return { ok: null, note: `${head} on the PR code; not checked` }
  if (base === "passed") return { ok: false, note: "passes on the unfixed code" }
  return {
    ok: true,
    note: base === "missing" ? "does not load on the unfixed code" : "fails on the unfixed code",
  }
}

const run = (cmd, args, cwd) =>
  spawnSync(cmd, args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 })

const runSuite = (root, pkg, runner, files, outDir, phase) => {
  const out = join(outDir, `${pkg.name.replace(/\W+/g, "_")}-${phase}.xml`)
  const cwd = join(root, pkg.dir)
  const rel = files.map((f) => relative(cwd, join(root, f)))
  const args =
    runner === "vitest"
      ? ["exec", "vitest", "run", "--reporter=junit", `--outputFile=${out}`, ...rel]
      : ["--test", "--test-reporter=junit", `--test-reporter-destination=${out}`, ...rel]
  const started = Date.now()
  run(runner === "vitest" ? "pnpm" : process.execPath, args, cwd)
  const seconds = (Date.now() - started) / 1000
  return { cases: existsSync(out) ? parseJunit(readFileSync(out, "utf8")) : [], seconds }
}

const build = (root, names) => {
  if (names.length === 0) return { ok: true, seconds: 0 }
  const started = Date.now()
  const res = run("pnpm", [...names.flatMap((n) => ["--filter", n]), "run", "build"], root)
  if (res.status !== 0) console.log(res.stdout.slice(-4000), res.stderr.slice(-4000))
  return { ok: res.status === 0, seconds: (Date.now() - started) / 1000 }
}

const showFile = (root, ref, path) => {
  try {
    return execFileSync("git", ["show", `${ref}:${path}`], {
      cwd: root,
      maxBuffer: 256 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    })
  } catch {
    return null
  }
}

const writeVersion = (root, path, content) => {
  const abs = join(root, path)
  if (content === null) rmSync(abs, { force: true })
  else {
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, content)
  }
}

const main = () => {
  const [base = "origin/next", head = "HEAD"] = process.argv.slice(2)
  const root = fileURLToPath(new URL("../../", import.meta.url))
  const config = JSON.parse(readFileSync(`${root}.github/test-ratchets.json`, "utf8")).failFirst
  const packages = workspacePackages(root)
  const changes = changedFiles(base, head, root)
  const { run: selected, skipped } = selectTests(changes, packages)
  const outDir = mkdtempSync(join(tmpdir(), "fail-first-"))
  const results = []
  const timings = []

  const original = new Map(
    changes.map(({ path }) => [
      path,
      existsSync(join(root, path)) ? readFileSync(join(root, path)) : null,
    ]),
  )
  try {
    for (const { path } of changes) writeVersion(root, path, showFile(root, head, path))

    const toBuild = cheapBuildSet(
      [...new Set(selected.map((s) => s.pkg.name))],
      packages,
      config.heavyPackages,
    )
    const headBuild = build(root, toBuild)
    timings.push(
      `build ${toBuild.join(", ") || "nothing"} on the PR code: ${headBuild.seconds.toFixed(0)}s`,
    )

    const groups = Map.groupBy(selected, (s) => s.pkg.name)
    const headRuns = new Map()
    for (const [name, items] of groups) {
      const r = runSuite(
        root,
        items[0].pkg,
        items[0].runner,
        items.map((i) => i.path),
        outDir,
        "head",
      )
      headRuns.set(name, r.cases)
      timings.push(`${name} on the PR code: ${r.seconds.toFixed(0)}s`)
    }

    const reverted = changes.filter(({ path }) => !isTestSupport(path))
    for (const { path } of reverted) writeVersion(root, path, showFile(root, base, path))
    const builtDirs = toBuild.map((n) => packages.find((p) => p.name === n).dir)
    const rebuild = reverted.some(({ path }) => builtDirs.some((d) => path.startsWith(`${d}/`)))
    if (rebuild) {
      const baseBuild = build(root, toBuild)
      timings.push(`rebuild on the unfixed code: ${baseBuild.seconds.toFixed(0)}s`)
    }

    for (const [name, items] of groups) {
      const r = runSuite(
        root,
        items[0].pkg,
        items[0].runner,
        items.map((i) => i.path),
        outDir,
        "base",
      )
      timings.push(`${name} on the unfixed code: ${r.seconds.toFixed(0)}s`)
      for (const item of items) {
        const headSource = showFile(root, head, item.path)?.toString() ?? ""
        const baseSource = showFile(root, base, item.path)?.toString() ?? ""
        const diff = git(["diff", "--no-renames", "-U0", base, head, "--", item.path], root)
        const tests = prTests(baseSource, headSource, addedLineNumbers(diff))
        const headCases = casesForFile(headRuns.get(name), item.path, item.pkg.dir, root)
        const baseCases = casesForFile(r.cases, item.path, item.pkg.dir, root)
        const headError = loadError(headCases, item.path)
        if (headError) {
          skipped.push({
            path: item.path,
            reason: `does not load on the PR code here: ${headError}`,
          })
          continue
        }
        for (const t of tests) {
          const v = verdict(statusOf(t.title, headCases), statusOf(t.title, baseCases))
          results.push({ ...t, path: item.path, ...v })
        }
      }
    }
  } finally {
    for (const [path, content] of original) writeVersion(root, path, content)
    rmSync(outDir, { recursive: true, force: true })
  }

  report(results, skipped, timings, config)
}

const report = (results, skipped, timings, config) => {
  const level = config.mode === "fail" ? "error" : "warning"
  const vacuous = results.filter((r) => r.ok === false && r.change === "added")
  for (const r of vacuous)
    annotate(
      level,
      `"${r.title}" passes on the unfixed code, so it proves nothing about the fix.`,
      {
        file: r.path,
        line: r.start,
        title: "Fail-first: proves nothing on the unfixed code",
      },
    )
  const lines = [
    "## Fail-first check",
    "",
    "| Test | File | Change | Result |",
    "| --- | --- | --- | --- |",
    ...results.map(
      (r) =>
        `| ${r.title.replace(/\|/g, "\\|")} | ${r.path} | ${r.change} | ${
          r.ok === false ? "**" : ""
        }${r.note}${r.ok === false ? "**" : ""} |`,
    ),
    "",
    skipped.length ? "Skipped:" : "Nothing skipped.",
    ...skipped.map((s) => `- \`${s.path}\`: ${s.reason}`),
    "",
    "Timings:",
    ...timings.map((t) => `- ${t}`),
    "",
  ]
  if (results.length === 0) lines.splice(2, 3, "No added or edited unit tests ran.")
  const markdown = lines.join("\n")
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown)
  console.log(markdown)
  if (config.mode === "fail" && vacuous.length > 0) process.exitCode = 1
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main()
