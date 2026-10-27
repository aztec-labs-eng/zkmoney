// Local verify gate: diff, task selection, build freshness, scheduling and failure reporting.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { test } from "node:test"

import { createPlan } from "./ci-plan.mjs"
import {
  buildFreshness,
  changedSince,
  excerpt,
  failedTestFiles,
  parseArgs,
  reproduce,
  schedule,
  verifyTasks,
  workspaceDeps,
} from "./verify.mjs"

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")

const pkg = (name, path, { scripts = {}, deps = [], devDeps = [] } = {}) => ({
  name,
  path,
  root: resolve(repoRoot, path),
  manifest: {
    name,
    scripts,
    dependencies: Object.fromEntries(deps.map((d) => [d, "workspace:*"])),
    devDependencies: Object.fromEntries(devDeps.map((d) => [d, "workspace:*"])),
  },
})

// The planner names a few packages by string, so those keep their real names.
const graph = [
  pkg("@x/core", "packages/core", {
    scripts: { build: "tsc -b", typecheck: "tsc --noEmit", test: "node --test" },
  }),
  pkg("@obsidion/contracts", "packages/contracts", {
    scripts: { build: "tsc -b" },
    deps: ["@x/core"],
  }),
  pkg("@obsidion/oxide-build", "packages/oxide-build", { scripts: { build: "node build" } }),
  pkg("@x/lint", "packages/lint-config"),
  pkg("@x/sdk", "packages/sdk", {
    scripts: { build: "tsc -b", test: "CI=true vitest run" },
    deps: ["@obsidion/contracts", "@obsidion/oxide-build"],
    devDeps: ["@x/lint"],
  }),
  pkg("@x/front", "packages/front-core", {
    scripts: { build: "tsc -b", typecheck: "tsc --noEmit && eslint", test: "vitest run" },
    deps: ["@x/sdk"],
  }),
  pkg("@x/wallet", "packages/web-wallet", {
    scripts: { build: "vite build", typecheck: "tsc --noEmit", test: "vitest run" },
    deps: ["@x/front"],
    devDeps: ["@x/cron"],
  }),
  pkg("@x/cron", "packages/backend/cron", {
    scripts: { build: "tsc --noEmit", test: "node --test" },
    deps: ["@x/core"],
  }),
  pkg("@obsidion/backend", "packages/backend"),
  ...[
    "@obsidion/zkmoney-api",
    "@obsidion/ci-sandbox-e2e",
    "@obsidion/ci-postgres",
    "@obsidion/ci-sandbox-sdk",
    "@obsidion/ci-sandbox-fpc",
    "@obsidion/ci-sandbox-front-core",
  ].map((name) => pkg(name, `packages/ci/${name.slice("@obsidion/".length)}`)),
]

const deps = workspaceDeps(graph)
const dependents = (name) => graph.filter((p) => deps.get(p.name).includes(name)).map((p) => p.name)
function closure(name, next) {
  const seen = new Set([name])
  const visit = (n) => next(n).forEach((m) => seen.has(m) || (seen.add(m), visit(m)))
  visit(name)
  return seen
}
// Stands in for pnpm's `...name` (dependents) and `name...` (dependencies) selectors.
const selectProjects = (filters) => {
  const names = new Set()
  for (const filter of filters) {
    const found = filter.startsWith("...")
      ? closure(filter.slice(3), dependents)
      : closure(filter.slice(0, -3), (n) => deps.get(n))
    for (const name of found) names.add(name)
  }
  return graph.filter(({ name }) => names.has(name)).sort((a, b) => a.path.localeCompare(b.path))
}
const plan = (files) =>
  createPlan({ files, workingTree: false }, { projects: graph, selectProjects })
const ids = (tasks) => tasks.map(({ id }) => id)

// Commits are written as raw objects so the fixture needs no git identity.
test("the diff spans committed, staged, unstaged, deleted and untracked files since the merge base", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "verify-git-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const git = (args, input) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8", input }).trim()
  const commit = (parents, message) => {
    const person = "fixture <fixture@example.com> 0 +0000"
    const body = [`tree ${git(["write-tree"])}`, ...parents.map((p) => `parent ${p}`)]
    body.push(`author ${person}`, `committer ${person}`, "", message, "")
    return git(["hash-object", "-t", "commit", "-w", "--stdin"], body.join("\n"))
  }
  git(["init", "-q"])
  for (const file of ["a", "b", "c", "d", "old"]) writeFileSync(join(dir, file), file)
  git(["add", "-A"])
  const base = commit([], "base")
  writeFileSync(join(dir, "a"), "committed")
  git(["mv", "old", "new"])
  git(["add", "-A"])
  const feature = commit([base], "feature")
  git(["update-ref", "refs/heads/main", commit([base], "main moves on")])
  git(["update-ref", "refs/heads/feature", feature])
  git(["symbolic-ref", "HEAD", "refs/heads/feature"])
  writeFileSync(join(dir, "b"), "staged")
  git(["add", "b"])
  writeFileSync(join(dir, "c"), "unstaged")
  rmSync(join(dir, "d"))
  writeFileSync(join(dir, "untracked"), "x")

  const { mergeBase, files } = changedSince("main", dir)
  assert.equal(mergeBase, base)
  assert.deepEqual(files, ["a", "b", "c", "d", "new", "old", "untracked"])
})

test("full mode runs exactly the CI plan's tasks, builds before checks", () => {
  const p = plan(["packages/sdk/src/x.ts"])
  const tasks = verifyTasks(p, graph, { quick: false, mergeBase: "abc" })
  const expected = [
    ...p.tasks.build.map((t) => `build ${t.package}`),
    ...p.tasks.test.map((t) => `test ${t.package}`),
    ...p.tasks.typecheck.map((t) => `typecheck ${t.package}`),
  ]
  assert.deepEqual(ids(tasks), expected)
  assert.ok(ids(tasks).includes("test @x/wallet"), "dependents are checked")
  const builds = tasks.filter((t) => t.kind === "build").map((t) => t.id)
  for (const check of tasks.filter((t) => t.kind !== "build")) assert.deepEqual(check.after, builds)
  assert.deepEqual(tasks.find((t) => t.id === "build @x/sdk").after.sort(), [
    "build @obsidion/contracts",
    "build @obsidion/oxide-build",
  ])
})

test("quick mode checks only changed packages after their dependency builds", () => {
  const p = plan(["packages/front-core/src/x.ts"])
  const tasks = verifyTasks(p, graph, { quick: true, mergeBase: "abc123" })
  assert.deepEqual(ids(tasks), [
    "build @obsidion/contracts",
    "build @x/core",
    "build @obsidion/oxide-build",
    "build @x/sdk",
    "typecheck @x/front",
    "test @x/front",
  ])
  assert.deepEqual(tasks.find((t) => t.id === "test @x/front").extraArgs, ["--changed", "abc123"])
})

test("quick mode skips a dependency build that emits nothing", () => {
  const p = plan(["packages/web-wallet/src/x.ts"])
  assert.ok(
    p.tasks.build.some((t) => t.package === "@x/cron"),
    "CI still builds it",
  )
  const builds = verifyTasks(p, graph, { quick: true, mergeBase: "m" }).filter(
    (t) => t.kind === "build",
  )
  assert.ok(builds.some((t) => t.package === "@x/front"))
  assert.ok(!builds.some((t) => t.package === "@x/cron"))
})

test("quick mode passes --changed only to a bare vitest run and falls back to build without typecheck", () => {
  const sdk = verifyTasks(plan(["packages/sdk/a.ts"]), graph, { quick: true, mergeBase: "m" })
  assert.deepEqual(sdk.find((t) => t.id === "test @x/sdk").extraArgs, ["--changed", "m"])
  assert.equal(sdk.find((t) => t.id === "typecheck @x/sdk").script, "build")

  const core = verifyTasks(plan(["packages/core/a.ts"]), graph, { quick: true, mergeBase: "m" })
  assert.deepEqual(ids(core), ["typecheck @x/core", "test @x/core"])
  assert.deepEqual(core.find((t) => t.id === "test @x/core").extraArgs, [])
})

test("documentation and repository-only changes select no tasks", () => {
  for (const files of [["docs/a.md"], ["scripts/verify.mjs"], [".github/workflows/x.yml"]]) {
    for (const quick of [false, true])
      assert.deepEqual(verifyTasks(plan(files), graph, { quick, mergeBase: "m" }), [])
  }
})

test("a build is current only when dist is newer than its sources and dependency outputs", (t) => {
  const root = mkdtempSync(join(tmpdir(), "verify-fresh-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const at = (path, seconds) => utimesSync(path, seconds, seconds)
  const source = join(root, "src.ts")
  writeFileSync(source, "")
  at(source, 1000)
  const listSources = () => [source]

  assert.equal(buildFreshness(root, [], { listSources }).current, false, "no dist")
  mkdirSync(join(root, "dist", "nested"), { recursive: true })
  const out = join(root, "dist", "nested", "out.js")
  writeFileSync(out, "")
  at(out, 2000)
  assert.deepEqual(buildFreshness(root, [], { listSources }), { current: true, output: 2000_000 })
  assert.equal(
    buildFreshness(root, [3000_000], { listSources }).current,
    false,
    "dependency rebuilt",
  )
  at(source, 3000)
  assert.equal(buildFreshness(root, [], { listSources }).current, false, "source edited")
  at(source, 1000)
  assert.equal(
    buildFreshness(root, [], { listSources: () => [join(root, "deleted.ts")] }).current,
    false,
  )
})

const job = (id, after = []) => ({ id, after })

test("the scheduler honors order and blocks the dependents of a failure", async () => {
  const started = []
  const tasks = [job("a"), job("b", ["a"]), job("c", ["b"]), job("d"), job("e", ["d"])]
  const results = await schedule(
    tasks,
    async (task, done) => {
      for (const id of task.after) assert.equal(done.get(id).status, "pass")
      started.push(task.id)
      return { status: task.id === "d" ? "fail" : "pass", ms: 0, output: "" }
    },
    { limit: 2 },
  )
  assert.deepEqual(started.sort(), ["a", "b", "c", "d"])
  assert.equal(results.get("d").status, "fail")
  assert.equal(results.get("e").status, "blocked")
  assert.deepEqual(await schedule([], async () => ({})), new Map())
})

const vitestFailure = `
> @x/wallet@ test /repo/packages/web-wallet
> vitest run --changed abc

 ✓ test/ok.test.ts (3 tests) 20ms
 ❯ test/bad.test.tsx (2 tests | 1 failed) 31ms
   × bad > rejects
${"   ✓ filler\n".repeat(200)}
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  test/bad.test.tsx > bad > rejects
AssertionError: expected 1 to be 2
 ❯ test/bad.test.tsx:12:5
 ❯ node_modules/.pnpm/vitest/dist/x.js:1:1

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯

 Test Files  1 failed | 1 passed (2)
      Tests  1 failed | 4 passed (5)
   Start at  10:00:00
   Duration  1.2s
 ELIFECYCLE  Test failed. See above for more details.
`

test("a Vitest failure is trimmed to the failed-tests block and its summary", () => {
  assert.deepEqual(excerpt(vitestFailure), [
    "⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯",
    " FAIL  test/bad.test.tsx > bad > rejects",
    "AssertionError: expected 1 to be 2",
    " ❯ test/bad.test.tsx:12:5",
    "⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯",
    " Test Files  1 failed | 1 passed (2)",
    "      Tests  1 failed | 4 passed (5)",
  ])
  assert.deepEqual(failedTestFiles(vitestFailure), ["test/bad.test.tsx"])
})

test("type and lint failures keep only error lines and their continuations", () => {
  const output = [
    "> tsc --noEmit && eslint",
    "src/a.ts(3,1): error TS2322: Type 'string' is not assignable to type 'number'.",
    "  Types of property 'x' are incompatible.",
    "src/fine.ts compiled",
    "/repo/packages/web-wallet/src/b.tsx",
    "  12:5  error  'x' is unused  no-unused-vars",
    "✖ 1 problem (1 error, 0 warnings)",
    " ELIFECYCLE  Command failed with exit code 1.",
  ].join("\n")
  assert.deepEqual(excerpt(output), [
    "src/a.ts(3,1): error TS2322: Type 'string' is not assignable to type 'number'.",
    "  Types of property 'x' are incompatible.",
    "/repo/packages/web-wallet/src/b.tsx",
    "  12:5  error  'x' is unused  no-unused-vars",
    "✖ 1 problem (1 error, 0 warnings)",
  ])
  const long = excerpt(Array.from({ length: 100 }, (_, i) => `error ${i}`).join("\n"), 10)
  assert.equal(long.length, 11)
  assert.equal(long.at(-1), "... 90 more lines (--verbose prints all)")
})

test("the reproduce command names the failing files when Vitest reports them", () => {
  const task = {
    kind: "test",
    package: "@x/wallet",
    script: "test",
    extraArgs: ["--changed", "abc"],
  }
  assert.equal(reproduce(task), "pnpm --filter @x/wallet run test --changed abc")
  assert.equal(
    reproduce(task, vitestFailure),
    "pnpm --filter @x/wallet exec vitest run test/bad.test.tsx",
  )
  assert.equal(
    reproduce({ kind: "typecheck", package: "@x/wallet", script: "typecheck", extraArgs: [] }),
    "pnpm --filter @x/wallet run typecheck",
  )
})

test("the CLI defaults to a full run against origin/next", () => {
  assert.deepEqual(parseArgs([]), {
    base: "origin/next",
    quick: false,
    verbose: false,
    dryRun: false,
  })
  assert.deepEqual(parseArgs(["--quick", "--verbose", "--base", "HEAD"]), {
    base: "HEAD",
    quick: true,
    verbose: true,
    dryRun: false,
  })
  assert.throws(() => parseArgs(["--base"]), /requires a ref/)
  assert.throws(() => parseArgs(["--nope"]), /unknown argument/)
})
