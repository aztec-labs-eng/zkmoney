// Planner and executor invariants over a synthetic package graph. These pin the safety semantics
// (ownership, closures, fail-open, rename handling, capability translation, plan schema) without
// snapshotting the real package inventory, which pnpm owns.
import assert from "node:assert/strict"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { test } from "node:test"

import {
  PAGE_BUDGET,
  capabilitiesFor,
  classifyFiles,
  createPlan,
  emitGithubOutputs,
  githubChangedFiles,
  packageTasks,
  parseArgs,
} from "./ci-plan.mjs"
import {
  formatCommand,
  runTasks,
  summarize,
  tasksForPlan,
  workspaceDependencies,
} from "./run-ci-plan.mjs"

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")

const pkg = (name, path, { scripts = {}, deps = [] } = {}) => ({
  name,
  path,
  root: resolve(repoRoot, path),
  manifest: {
    name,
    scripts,
    dependencies: Object.fromEntries(deps.map((d) => [d, "workspace:*"])),
  },
})

// A shape, not the inventory: the planner names a few packages by string (external inputs,
// capability owners and build requirements), so those keep their real names and are all present.
const graph = [
  pkg("@x/core", "packages/core", {
    scripts: { build: "tsc -b", typecheck: "tsc --noEmit", test: "node --test" },
  }),
  pkg("@obsidion/contracts", "packages/contracts", {
    scripts: { build: "tsc -b", test: "vitest run" },
    deps: ["@x/core"],
  }),
  pkg("@obsidion/oxide-build", "packages/oxide-build", { scripts: { build: "node build" } }),
  pkg("@x/sdk", "packages/sdk", {
    scripts: { build: "tsc -b", test: "vitest run" },
    deps: ["@obsidion/contracts", "@obsidion/oxide-build"],
  }),
  pkg("@obsidion/backend", "packages/backend"),
  pkg("@obsidion/l2-contracts-deployer", "packages/tooling/l2-contracts-deployer", {
    scripts: { build: "tsc --noEmit", typecheck: "tsc --noEmit", test: "vitest run" },
    deps: ["@x/sdk"],
  }),
  pkg("@obsidion/sandbox-env", "packages/tooling/sandbox-env", {
    scripts: { build: "tsc --noEmit", test: "vitest run" },
    deps: ["@obsidion/l2-contracts-deployer"],
  }),
  pkg("@x/account-service", "packages/backend/account-service", {
    scripts: { build: "tsc --noEmit", test: "vitest run" },
    deps: ["@x/core"],
  }),
  pkg("@x/front-core", "packages/front-core", {
    scripts: { build: "tsc -b", test: "vitest run" },
    deps: ["@x/sdk"],
  }),
  pkg("@obsidion/desktop-download-web", "packages/desktop-download-web", {
    scripts: { build: "vite build", test: "vitest run" },
  }),
  pkg("@obsidion/zkmoney-api", "packages/backend/zkmoney-api", {
    scripts: { build: "tsc --noEmit", test: "vitest run" },
    deps: ["@x/core"],
  }),
  pkg("@obsidion/ci-postgres", "packages/ci/postgres", {
    deps: ["@x/account-service", "@obsidion/zkmoney-api"],
  }),
  pkg("@obsidion/ci-sandbox-front-core", "packages/ci/sandbox-front-core", {
    deps: ["@x/front-core"],
  }),
  pkg("@obsidion/ci-sandbox-e2e", "packages/ci/sandbox-e2e", {
    deps: ["@x/front-core", "@obsidion/sandbox-env"],
  }),
  pkg("@obsidion/ci-sandbox-sdk", "packages/ci/sandbox-sdk", { deps: ["@x/sdk"] }),
  pkg("@obsidion/ci-sandbox-fpc", "packages/ci/sandbox-fpc", {
    deps: ["@obsidion/l2-contracts-deployer", "@x/sdk"],
  }),
]

// pnpm filter semantics over the fixture: `...name` is the package and its dependents, `name...`
// the package and its dependencies.
function selectorFor(projects) {
  const byName = new Map(projects.map((p) => [p.name, p]))
  const deps = (name) => Object.keys(byName.get(name)?.manifest.dependencies ?? {})
  const dependents = (name) =>
    projects.filter((p) => deps(p.name).includes(name)).map((p) => p.name)
  const closure = (start, next) => {
    const seen = new Set()
    const stack = [start]
    while (stack.length > 0) {
      const name = stack.pop()
      if (seen.has(name)) continue
      seen.add(name)
      stack.push(...next(name))
    }
    return seen
  }
  return (filters) => {
    const selected = new Set()
    for (const filter of filters) {
      if (filter.startsWith("..."))
        for (const n of closure(filter.slice(3), dependents)) selected.add(n)
      else if (filter.endsWith("..."))
        for (const n of closure(filter.slice(0, -3), deps)) selected.add(n)
      else selected.add(filter)
    }
    return projects.filter((p) => selected.has(p.name)).sort((a, b) => a.path.localeCompare(b.path))
  }
}

const plan = (files) =>
  createPlan({ files }, { projects: graph, selectProjects: selectorFor(graph) })
const classify = (files) => classifyFiles(files, graph)
const enabled = (capabilities) =>
  Object.entries(capabilities)
    .filter(([, on]) => on)
    .map(([name]) => name)
    .sort()

test("a file belongs to the most specific package containing it", () => {
  const result = classify([
    "packages/backend/account-service/src/app.ts",
    "packages/tooling/l2-contracts-deployer/src/deploy.ts",
  ])
  assert.deepEqual(result.directPackages, ["@obsidion/l2-contracts-deployer", "@x/account-service"])
  assert.deepEqual(
    result.packageFiles.map((f) => f.package),
    ["@x/account-service", "@obsidion/l2-contracts-deployer"],
  )
})

test("documentation schedules nothing; bundled product markdown resolves to its package", () => {
  const docs = classify(["docs/README.md", "README.md", "packages/sdk/README.md"])
  assert.equal(docs.documentationFiles.length, 3)
  assert.deepEqual(docs.directPackages, [])
  assert.deepEqual(enabled(plan(["docs/README.md"]).capabilities), [])

  const bundled = classify([
    "packages/desktop-download-web/content/desktop.md",
    "packages/desktop-download-web/content/guide.md",
  ])
  assert.deepEqual(bundled.documentationFiles, [])
  assert.deepEqual(bundled.directPackages, ["@obsidion/desktop-download-web"])
})

test("structural inputs outside package directories seed their real owner", () => {
  const result = classify([
    "vendor/oxide/yarn-project/oxide-lib/src/x.ts",
    "scripts/build_contracts.sh",
    "scripts/dev-env/sandbox-up.sh",
  ])
  assert.deepEqual(result.directPackages, [
    "@obsidion/ci-sandbox-e2e",
    "@obsidion/contracts",
    "@obsidion/oxide-build",
  ])
  assert.deepEqual(result.outsideWorkspaceFiles, [])
})

test("the reader provisioner seeds its Postgres owner and keeps the Terraform target", () => {
  const p = plan(["iac/scripts/cloud-console-reader.sh"])
  assert.deepEqual(p.directPackages, ["@obsidion/zkmoney-api"])
  assert.deepEqual(p.externalTargets, ["iac"])
  assert.deepEqual(p.outsideWorkspaceFiles, [])
  assert.equal(p.capabilities.postgres, true)
  assert.equal(p.capabilities.iac, true)
  assert.equal(p.capabilities.sandbox, false)
  const sibling = plan(["iac/scripts/rds-bootstrap.sh"])
  assert.deepEqual(sibling.directPackages, [])
  assert.deepEqual(sibling.externalTargets, ["iac"])
  assert.equal(sibling.capabilities.postgres, false)
})

test("GitHub automation runs repository invariants without widening selection", () => {
  const files = [
    ".github/workflows/ci.yml",
    ".github/workflows/ci-sandbox.yml",
    ".github/workflows/ci-infra.yml",
    ".github/workflows/deploy-infra.yml",
    ".github/workflows/deploy-web-wallet.yml",
    ".github/scripts/tf-check.sh",
    ".github/scripts/tf-plan.sh",
    ".github/scripts/tf-apply.sh",
    ".github/scripts/publish-manifest.sh",
    ".github/actions/setup-pnpm/action.yml",
  ]
  const result = classify(files)
  assert.deepEqual(result.repositoryFiles, files)
  assert.deepEqual(result.workspaceGlobalFiles, [])
  assert.deepEqual(result.directPackages, [])
  const p = plan(files)
  assert.deepEqual(p.affectedPackages, [])
  assert.deepEqual(enabled(p.capabilities), ["repoChecks"])
})

test("root developer-tool configuration is repository-only", () => {
  const files = [
    ".editorconfig",
    ".gitignore",
    ".nvmrc",
    ".prettierignore",
    ".prettierrc",
    ".prettierrc.json",
  ]
  const result = classify(files)
  assert.deepEqual(result.repositoryFiles, files)
  assert.deepEqual(result.outsideWorkspaceFiles, [])

  const p = plan(files)
  assert.deepEqual(p.affectedPackages, [])
  assert.deepEqual(enabled(p.capabilities), ["repoChecks"])
})

test("standalone Electron sources select their independently managed target", () => {
  const desktop = plan(["packages/web-wallet-desktop/src/main.ts"])
  assert.deepEqual(desktop.externalTargets, ["desktop"])
  assert.deepEqual(enabled(desktop.capabilities), ["desktop", "repoChecks"])
  assert.deepEqual(desktop.repositoryFiles, [])
})

test("known developer tooling and self-triggering harnesses are repository-only", () => {
  const files = [
    "scripts/ci-plan.test.mjs",
    "scripts/passkeys/assert-target.mjs",
    "scripts/reorg-l1.mjs",
    "scripts/verify-core-isolation.mjs",
  ]
  const result = classify(files)
  assert.deepEqual(result.repositoryFiles, files)
  assert.deepEqual(result.outsideWorkspaceFiles, [])
})

test("root manifests and the planner select the whole graph without external fail-open", () => {
  for (const file of ["pnpm-lock.yaml", "package.json", "patches/x.patch", "scripts/ci-plan.mjs"]) {
    const p = plan([file])
    assert.deepEqual(p.workspaceGlobalFiles, [file])
    assert.equal(p.affectedPackages.length, graph.length, file)
    assert.equal(p.capabilities.iac, false, file)
    assert.equal(p.capabilities.desktop, false, file)
    assert.equal(p.capabilities.sandboxSdk, true, file)
  }
})

test("an unknown non-documentation input fails open everywhere", () => {
  const p = plan(["scripts/some-new-tool.sh"])
  assert.deepEqual(p.outsideWorkspaceFiles, ["scripts/some-new-tool.sh"])
  assert.equal(p.affectedPackages.length, graph.length)
  assert.equal(p.capabilities.iac, true)
  assert.equal(p.capabilities.desktop, true)
})

test("a package change selects dependents, then the closure needed to build their tasks", () => {
  const p = plan(["packages/core/src/index.ts"])
  assert.deepEqual(p.directPackages, ["@x/core"])
  assert.ok(p.affectedPackages.includes("@x/sdk"))
  assert.ok(p.affectedPackages.includes("@obsidion/l2-contracts-deployer"))
  assert.ok(p.affectedPackages.includes("@obsidion/ci-postgres"))
  assert.ok(!p.affectedPackages.includes("@obsidion/desktop-download-web"))
  assert.ok(p.buildPackages.includes("@obsidion/oxide-build"), "build closure reaches the adapter")
  assert.ok(!p.buildPackages.includes("@obsidion/desktop-download-web"))
  assert.deepEqual(p.requirements, { oxide: true, contractArtifacts: true })
})

test("only declared scripts become tasks and a duplicate typecheck is dropped", () => {
  const p = plan(["packages/core/src/index.ts"])
  const names = (script) => p.tasks[script].map((t) => t.package)
  assert.ok(
    !names("build").some((n) => n.startsWith("@obsidion/ci-")),
    "graph owners have no tasks",
  )
  assert.ok(names("test").includes("@x/core"))
  assert.ok(!names("test").includes("@obsidion/oxide-build"))
  assert.ok(names("typecheck").includes("@x/core"))
  assert.ok(!names("typecheck").includes("@obsidion/l2-contracts-deployer"), "byte-identical to build")
  assert.deepEqual(packageTasks([graph[0]], "missing"), [])
})

test("environment suites come from affected graph owners", () => {
  const p = plan(["packages/front-core/src/x.ts"])
  assert.deepEqual(enabled(p.capabilities), [
    "packageTasks",
    "repoChecks",
    "sandbox",
    "sandboxE2e",
    "sandboxFrontCore",
  ])
  const caps = capabilitiesFor(
    { affectedPackages: ["@obsidion/ci-postgres"], externalTargets: [], repositoryFiles: [] },
    { selectAll: false, failOpenAll: false },
  )
  assert.equal(caps.postgres, true)
  assert.equal(caps.sandbox, false)
})

test("an explicit file list is isolated from the working tree", () => {
  const p = plan(["packages/sdk/src/x.ts"])
  assert.deepEqual(p.changedFiles, ["packages/sdk/src/x.ts"])
  assert.equal(p.source.workingTree, false)
  assert.equal(p.version, 6)
})

test("a package the planner names by string must exist in the workspace", () => {
  const withoutAdapter = graph.filter((p) => p.name !== "@obsidion/oxide-build")
  assert.throws(
    () =>
      createPlan(
        { files: ["vendor/oxide/x.ts"] },
        { projects: withoutAdapter, selectProjects: selectorFor(withoutAdapter) },
      ),
    /missing from the workspace: @obsidion\/oxide-build$/,
  )
})

function fakeGithub({ eventName, items = [], payload = {}, sha = "abc" }) {
  const context = { eventName, payload, sha, repo: { owner: "o", repo: "r" } }
  const github = {
    paginate: async () => items,
    rest: {
      pulls: { listFiles: {} },
      repos: {
        listPullRequestsAssociatedWithCommit: async () => ({ data: payload.associated ?? [] }),
        compareCommitsWithBasehead: async () => ({ data: { files: items } }),
      },
    },
  }
  return { github, context }
}

test("a rename affects both the old and the new owner", async () => {
  const files = await githubChangedFiles(
    fakeGithub({
      eventName: "pull_request",
      payload: { pull_request: { number: 1 } },
      items: [{ filename: "packages/sdk/moved.ts", previous_filename: "packages/core/moved.ts" }],
    }),
  )
  assert.deepEqual(files.sort(), ["packages/core/moved.ts", "packages/sdk/moved.ts"])
})

test("an incomplete diff fails open", async () => {
  const tooMany = Array.from({ length: PAGE_BUDGET }, (_, i) => ({
    filename: `packages/sdk/${i}.ts`,
  }))
  assert.equal(
    await githubChangedFiles(
      fakeGithub({
        eventName: "pull_request",
        payload: { pull_request: { number: 1 } },
        items: tooMany,
      }),
    ),
    null,
  )
  assert.equal(
    await githubChangedFiles(
      fakeGithub({ eventName: "push", payload: { before: "0".repeat(40), after: "abc" } }),
    ),
    null,
  )
  assert.equal(
    await githubChangedFiles(
      fakeGithub({ eventName: "workflow_dispatch", payload: { associated: [] } }),
    ),
    null,
  )
  const dispatched = await githubChangedFiles(
    fakeGithub({
      eventName: "workflow_dispatch",
      sha: "head",
      payload: { associated: [{ state: "open", head: { sha: "head" }, number: 7 }] },
      items: [{ filename: "packages/sdk/a.ts" }],
    }),
  )
  assert.deepEqual(dispatched, ["packages/sdk/a.ts"])
})

test("GitHub outputs carry every capability and the requirements as booleans", () => {
  const outputs = new Map()
  const core = { setOutput: (k, v) => outputs.set(k, v), info: () => {} }
  emitGithubOutputs(plan(["packages/front-core/src/x.ts"]), core)
  assert.equal(outputs.get("sandbox_front_core"), "true")
  assert.equal(outputs.get("postgres"), "false")
  assert.equal(outputs.get("requires_oxide"), "true")
  assert.equal(JSON.parse(outputs.get("plan")).version, 6)
  for (const [key, value] of outputs) {
    if (key !== "plan") assert.ok(value === "true" || value === "false", `${key}=${value}`)
  }
})

test("the executor rejects unknown plan schemas and orders build before test before typecheck", () => {
  const deps = workspaceDependencies(graph)
  assert.throws(() => tasksForPlan({ version: 5, tasks: {} }, deps), /unsupported CI plan version/)
  assert.deepEqual(
    tasksForPlan({ version: 6, tasks: { build: [], test: [], typecheck: [] } }, deps),
    [],
  )
  const tasks = tasksForPlan(plan(["packages/core/src/index.ts"]), deps)
  const scripts = tasks.map(({ script }) => script).join(" ")
  assert.match(scripts, /^(build )+(test )+(typecheck ?)+$/)
  assert.ok(tasks.some(({ id }) => id === "build @obsidion/oxide-build"))
  assert.equal(formatCommand(tasks[0]), `pnpm --filter ${tasks[0].package} run build`)
})

test("a task needs its own build and the transitive builds of its dependencies", () => {
  const tasks = tasksForPlan(plan(["packages/core/src/index.ts"]), workspaceDependencies(graph))
  const needs = (id) => tasks.find((task) => task.id === id).needs.sort()
  assert.deepEqual(needs("build @x/core"), [])
  assert.deepEqual(needs("build @x/front-core"), [
    "build @obsidion/contracts",
    "build @obsidion/oxide-build",
    "build @x/core",
    "build @x/sdk",
  ])
  assert.deepEqual(needs("test @x/core"), ["build @x/core"])
  assert.deepEqual(needs("typecheck @x/core"), ["build @x/core"])
})

const synthetic = (specs) =>
  specs.map(([script, name, needs = []]) => ({
    id: `${script} ${name}`,
    package: name,
    script,
    needs,
  }))

test("the executor runs every task a failure does not block and skips only dependent tasks", async () => {
  const tasks = synthetic([
    ["build", "a"],
    ["build", "b", ["build a"]],
    ["build", "c"],
    ["test", "a", ["build a"]],
    ["test", "b", ["build a", "build b"]],
    ["test", "c", ["build c"]],
    ["typecheck", "c", ["build c"]],
  ])
  const ran = []
  const results = await runTasks(
    tasks,
    async (task) => {
      ran.push(task.id)
      return task.id === "build a" || task.id === "test c" ? 1 : 0
    },
    { log: () => {} },
  )
  assert.deepEqual(ran, ["build a", "build c", "test c", "typecheck c"])
  assert.deepEqual(results.get("build b"), { status: "skipped", cause: "build a" })
  assert.deepEqual(results.get("test b"), { status: "skipped", cause: "build a" })
  const { failed, lines } = summarize(tasks, results)
  assert.deepEqual(
    failed.map(({ id }) => id),
    ["build a", "test c"],
  )
  assert.match(lines[0], /2 passed, 2 failed, 3 skipped/)
  assert.ok(lines.includes("  skipped test b (blocked by build a)"))
})

test("the executor starts a build only after the builds it needs pass and caps concurrency", async () => {
  const tasks = synthetic([
    ["build", "base"],
    ["build", "mid", ["build base"]],
    ["build", "top", ["build base", "build mid"]],
    ...["w", "x", "y", "z", "v"].map((name) => ["build", name]),
  ])
  const finished = new Set()
  let active = 0
  let peak = 0
  await runTasks(
    tasks,
    async (task) => {
      for (const need of task.needs)
        assert.ok(finished.has(need), `${task.id} started before ${need}`)
      peak = Math.max(peak, ++active)
      await new Promise((r) => setTimeout(r, 5))
      active--
      finished.add(task.id)
      return 0
    },
    { log: () => {} },
  )
  assert.equal(finished.size, tasks.length)
  assert.equal(peak, 4)
})

test("the CLI defaults to the working tree only when given nothing else", () => {
  assert.equal(parseArgs([]).workingTree, true)
  assert.equal(parseArgs(["--file", "a"]).workingTree, undefined)
  assert.equal(parseArgs(["--base", "origin/next"]).base, "origin/next")
  assert.throws(() => parseArgs(["--bogus"]), /unknown argument/)
})
