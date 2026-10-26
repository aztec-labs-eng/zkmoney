import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { cacheContext } from "../src/context.ts"
import { prOverlay } from "../src/overlay.ts"
import { createStore } from "../src/store.ts"
import { executeCachedPlan, prepareCachePlan, recordResults, trustedWriter, validReceipt } from "../src/cache.ts"

import type { Options, Plan, Project, Script, Task } from "../src/types.ts"

function fixture(t: TestContext) {
  const base = mkdtempSync(join(tmpdir(), "ci-execution-"))
  const root = join(base, "repo")
  mkdirSync(root)
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" })
  const put = (path: string, value: string) => {
    mkdirSync(join(root, path, ".."), { recursive: true })
    writeFileSync(join(root, path), value)
  }
  git("init", "-q")
  put(".gitignore", "dist\n.context\n")
  const projects: Project[] = ["core", "app"].map((name) => {
    const path = `packages/${name}`
    const dependencies: Record<string, string> = name === "app" ? { "@test/core": "workspace:*" } : {}
    const manifest = {
      type: "module",
      name: `@test/${name}`,
      scripts: {
        build: "rm -rf dist && node --experimental-strip-types build.ts",
        test: "node --experimental-strip-types test.ts",
      },
      dependencies,
    }
    put(`${path}/package.json`, JSON.stringify(manifest))
    put(`${path}/source.txt`, name)
    put(
      `${path}/build.ts`,
      'import {mkdirSync,readFileSync,writeFileSync} from "node:fs";mkdirSync("dist",{recursive:true});writeFileSync("dist/value",readFileSync("source.txt"));',
    )
    put(
      `${path}/test.ts`,
      'import {readFileSync} from "node:fs";if(readFileSync("dist/value","utf8")!==readFileSync("source.txt","utf8"))process.exit(7)',
    )
    return { name: manifest.name, path, root: join(root, path), manifest }
  })
  git("add", ".")
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "fixture")
  const tasks: Record<Script, Task[]> = { build: [], test: [], typecheck: [] }
  for (const script of ["build", "test", "typecheck"] as const) {
    for (const project of projects) {
      const command = project.manifest.scripts?.[script]
      if (command) tasks[script].push({ package: project.name, path: project.path, script, command })
    }
  }
  const plan: Plan = {
    version: 6,
    tasks,
    capabilities: { packageTasks: true, repoChecks: true, sandbox: false },
    outsideWorkspaceFiles: [],
    requirements: { oxide: false, contractArtifacts: false },
  }
  const store = createStore(join(base, "cache"), { writable: true })
  const options: Options = {
    root,
    projects,
    store,
    capabilityOwners: { postgres: "@obsidion/ci-postgres", sandboxSdk: "@obsidion/ci-sandbox-sdk" },
    context: { runtime: "fixture-runtime", environment: "digest", mutableProfile: false },
  }
  const calls: string[] = []
  const execute = async (execution: Plan) => {
    for (const phase of Object.values(execution.tasks))
      for (const task of phase) {
        calls.push(`${task.package}:${task.script}`)
        execFileSync(
          process.execPath,
          ["--experimental-strip-types", task.script === "build" ? "build.ts" : "test.ts"],
          { cwd: join(root, task.path!), stdio: "pipe" },
        )
      }
  }
  return { root, put, git, plan, options, store, execute, calls, projects }
}

test("cold execution, cross-commit reuse, and dependency output restoration", async (t) => {
  const f = fixture(t)
  const original = structuredClone(f.plan)
  const cold = await prepareCachePlan(f.plan, f.options)
  await executeCachedPlan(cold, f.execute, f.options)
  assert.equal(f.calls.length, 4)
  f.git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "--allow-empty",
    "-qm",
    "another PR",
  )
  const warm = await prepareCachePlan(f.plan, f.options)
  assert.equal(warm.executionPlan.capabilities.packageTasks, false)
  assert.deepEqual(f.plan, original)
  rmSync(join(f.root, "packages/core/dist"), { recursive: true })
  f.put("packages/app/source.txt", "changed")
  const partial = await prepareCachePlan(f.plan, f.options)
  f.calls.length = 0
  await executeCachedPlan(partial, f.execute, f.options)
  assert.deepEqual(f.calls, ["@test/app:build", "@test/app:test"])
  assert.equal(readFileSync(join(f.root, "packages/core/dist/value"), "utf8"), "core")
})

test("damaged artifact rebuilds and a changed checkout cannot reuse a stale envelope", async (t) => {
  const f = fixture(t)
  await executeCachedPlan(await prepareCachePlan(f.plan, f.options), f.execute, f.options)
  const warm = await prepareCachePlan(f.plan, f.options)
  const core = warm.units.find((unit) => unit.id === "@test/core:build")
  assert.ok(core?.receipt?.artifact)
  await f.store.write(`artifacts/${core.receipt.artifact}.gz`, Buffer.from("damaged"))
  f.put("packages/app/source.txt", "changed after planning")
  f.calls.length = 0
  await executeCachedPlan(warm, f.execute, f.options)
  assert.deepEqual(f.calls, ["@test/core:build", "@test/app:build", "@test/app:test"])
})

test("hosted failure quarantines a planned hit that failed during artifact fallback", async (t) => {
  const f = fixture(t)
  await executeCachedPlan(await prepareCachePlan(f.plan, f.options), f.execute, f.options)
  const envelope = await prepareCachePlan(f.plan, { ...f.options, fresh: true })
  const build = envelope.units.find((unit) => unit.id === "@test/core:build")!
  assert.equal(build.hit, true)
  await f.store.write(`artifacts/${build.receipt!.artifact}.gz`, Buffer.from("corrupt"))
  const publishStore = createStore(join(f.root, ".context/failed-stage"), { writable: true })
  await assert.rejects(
    executeCachedPlan(
      envelope,
      async () => {
        throw new Error("rebuild failed")
      },
      { ...f.options, publishStore },
    ),
    /rebuild failed/,
  )
  await recordResults(envelope, { packageTasks: "failure" }, { ...f.options, publishStore })
  assert.equal((await prepareCachePlan(f.plan, f.options)).units.find((unit) => unit.id === build.id)!.hit, false)
})

test("fresh verification reruns tests with cached build outputs; observation never skips", async (t) => {
  const f = fixture(t)
  await executeCachedPlan(await prepareCachePlan(f.plan, f.options), f.execute, f.options)
  f.calls.length = 0
  const fresh = await prepareCachePlan(f.plan, { ...f.options, fresh: true })
  await executeCachedPlan(fresh, f.execute, f.options)
  assert.deepEqual(f.calls, ["@test/core:test", "@test/app:test"])
  const observed = await prepareCachePlan(f.plan, { ...f.options, observe: true })
  assert.ok(observed.units.every((unit) => unit.wouldHit && !unit.hit))
  f.calls.length = 0
  await executeCachedPlan(observed, f.execute, f.options)
  assert.equal(f.calls.length, 4)
})

test("a failed or input-mutating command cannot create a successful test receipt", async (t) => {
  const f = fixture(t)
  const cold = await prepareCachePlan(f.plan, f.options)
  await assert.rejects(
    executeCachedPlan(
      cold,
      async () => {
        throw new Error("real failure")
      },
      f.options,
    ),
    /real failure/,
  )
  assert.ok((await prepareCachePlan(f.plan, f.options)).units.every((unit) => !unit.hit))
  await executeCachedPlan(
    cold,
    async (execution) => {
      await f.execute(execution)
      if (execution.tasks.test.length) f.put("packages/app/source.txt", "mutated during test")
    },
    f.options,
  )
  const app = cold.units.find((unit) => unit.id === "@test/app:test")
  assert.ok(app)
  assert.equal(await f.store.read(`results/${app.key}.json`), null)
})

test("environment groups are filtered before allocation and trusted failures revoke old passes", async (t) => {
  const f = fixture(t)
  const owner: Project = {
    name: "@obsidion/ci-postgres",
    path: "packages/ci/postgres",
    root: join(f.root, "packages/ci/postgres"),
    manifest: { name: "@obsidion/ci-postgres", dependencies: { "@test/core": "workspace:*" } },
  }
  f.put(`${owner.path}/package.json`, JSON.stringify(owner.manifest))
  f.options.projects.push(owner)
  f.plan.capabilities.postgres = true
  const first = await prepareCachePlan(f.plan, f.options)
  await recordResults(first, { postgres: "success" }, f.options)
  const warm = await prepareCachePlan(f.plan, f.options)
  assert.equal(warm.executionPlan.capabilities.postgres, false)
  const nightly = await prepareCachePlan(f.plan, { ...f.options, fresh: true })
  assert.equal(nightly.executionPlan.capabilities.postgres, true)
  await recordResults(nightly, { postgres: "failure" }, f.options)
  assert.equal((await prepareCachePlan(f.plan, f.options)).executionPlan.capabilities.postgres, true)
  await recordResults(first, { postgres: "skipped" }, f.options)
  assert.equal((await prepareCachePlan(f.plan, f.options)).executionPlan.capabilities.postgres, true)
})

test("hosted publication requires staged matching package evidence and artifact bytes", async (t) => {
  const f = fixture(t)
  const publishStore = createStore(join(f.root, ".context/stage"), { writable: true })
  const cold = await prepareCachePlan(f.plan, f.options)
  await recordResults(cold, { packageTasks: "success" }, { ...f.options, publishStore })
  assert.ok((await prepareCachePlan(f.plan, f.options)).units.every((unit) => !unit.hit))
  await executeCachedPlan(cold, f.execute, { ...f.options, publishStore })
  await recordResults(cold, { packageTasks: "success" }, { ...f.options, publishStore })
  assert.ok((await prepareCachePlan(f.plan, f.options)).units.every((unit) => unit.hit))
})

test("receipt freshness, identities, and writer trust do not cross the PR boundary", () => {
  const unit = { id: "test", key: "a".repeat(64) }
  const record = {
    version: 1,
    status: "passed",
    ...unit,
    completedAt: 1_000_000,
    artifact: null,
    executionId: "fixture",
  }
  assert.ok(validReceipt(record, unit, 1_000_001))
  assert.equal(validReceipt(record, unit, 1_000_000 + 8 * 86400_000), false)
  assert.equal(validReceipt({ ...record, completedAt: 2_000_000 }, unit, 1_000_000), false)
  assert.equal(validReceipt({ ...record, key: "b".repeat(64) }, unit, 1_000_001), false)
  const env = {
    GITHUB_ACTIONS: "true",
    CI_CACHE_WRITE: "true",
    GITHUB_REF: "refs/heads/next",
    GITHUB_EVENT_NAME: "push",
  }
  assert.equal(trustedWriter(env), true)
  for (const event of ["pull_request", "pull_request_target", "workflow_dispatch", "workflow_run"])
    assert.equal(trustedWriter({ ...env, GITHUB_EVENT_NAME: event }), false)
  assert.equal(trustedWriter({ ...env, GITHUB_REF: "refs/heads/feature" }), false)
  assert.equal(trustedWriter({ ...env, GITHUB_EVENT_NAME: "schedule", CI_CACHE_DEFAULT_BRANCH: "next" }), true)
  assert.equal(trustedWriter({ ...env, GITHUB_EVENT_NAME: "schedule" }), false)
})

test("a fresh local failure quarantines old passes, including delayed successful publication", async (t) => {
  const f = fixture(t)
  const older = await prepareCachePlan(f.plan, f.options)
  const publishStore = createStore(join(f.root, ".context/stage"), { writable: true })
  await executeCachedPlan(older, f.execute, { ...f.options, publishStore })
  await recordResults(older, { packageTasks: "success" }, { ...f.options, publishStore })
  const fresh = await prepareCachePlan(f.plan, { ...f.options, fresh: true })
  assert.ok(fresh.units.filter((unit) => unit.script === "test").every((unit) => unit.wouldHit && !unit.hit))
  await assert.rejects(
    executeCachedPlan(
      fresh,
      async () => {
        throw new Error("fresh failure")
      },
      f.options,
    ),
    /fresh failure/,
  )
  await recordResults(older, { packageTasks: "success" }, { ...f.options, publishStore })
  const after = await prepareCachePlan(f.plan, f.options)
  assert.ok(after.units.filter((unit) => unit.script === "test").every((unit) => !unit.hit))
  assert.ok(after.units.filter((unit) => unit.script === "build").every((unit) => unit.hit))
})

test("staged package evidence belongs to one execution, even with identical inputs", async (t) => {
  const f = fixture(t)
  const older = await prepareCachePlan(f.plan, f.options)
  const current = await prepareCachePlan(f.plan, f.options)
  assert.notEqual(current.executionId, older.executionId)
  const publishStore = createStore(join(f.root, ".context/stage"), { writable: true })
  await executeCachedPlan(older, f.execute, { ...f.options, publishStore })
  await recordResults(current, { packageTasks: "success" }, { ...f.options, publishStore })
  assert.ok((await prepareCachePlan(f.plan, f.options)).units.every((unit) => !unit.hit))
  await recordResults(older, { packageTasks: "success" }, { ...f.options, publishStore })
  assert.ok((await prepareCachePlan(f.plan, f.options)).units.every((unit) => unit.hit))
})

test("worker environment changes, credential outages and fresh mode override preflight hits", async (t) => {
  const f = fixture(t)
  await executeCachedPlan(await prepareCachePlan(f.plan, f.options), f.execute, f.options)
  const warm = await prepareCachePlan(f.plan, f.options)
  assert.ok(warm.units.every((unit) => unit.hit))
  f.calls.length = 0
  await executeCachedPlan(warm, f.execute, {
    ...f.options,
    context: { runtime: "fixture-runtime", environment: "different-digest", mutableProfile: false },
  })
  assert.equal(f.calls.length, 4)
  f.calls.length = 0
  await executeCachedPlan(warm, f.execute, { ...f.options, observe: true })
  assert.equal(f.calls.length, 4)
  f.calls.length = 0
  await executeCachedPlan(warm, f.execute, { ...f.options, fresh: true })
  assert.deepEqual(f.calls, ["@test/core:test", "@test/app:test"])
})

test("effective environment hashing is stable, includes declared secrets, and exposes only a digest", () => {
  const env = {
    CI_CACHE_CONTEXT: "ami-runtime",
    CI_CACHE_ENV_KEYS: "SERVICE_SECRET",
    SERVICE_SECRET: "fixture-secret-value",
    VITE_FEATURE_FLAG: "enabled",
    AWS_SESSION_TOKEN: "unrelated",
  }
  const first = cacheContext(env)
  assert.ok(first)
  assert.equal(first.environment.length, 64)
  assert.equal(JSON.stringify(first).includes(env.SERVICE_SECRET), false)
  assert.deepEqual(cacheContext({ ...env, AWS_SESSION_TOKEN: "rotated" }), first)
  assert.notEqual(cacheContext({ ...env, SERVICE_SECRET: "changed" })?.environment, first.environment)
  assert.notEqual(cacheContext({ ...env, VITE_FEATURE_FLAG: "disabled" })?.environment, first.environment)
  assert.equal(
    cacheContext({ ...env, VITE_CONFIG_PROFILE_URL: "https://config.example.invalid/profile" })?.mutableProfile,
    true,
  )
  assert.equal(cacheContext({ VITE_FEATURE_FLAG: "enabled" }), undefined)
})

test("PR receipts accumulate across updates and rebuild missing outputs on a partial hit", async (t) => {
  const f = fixture(t)
  const local = createStore(join(f.root, ".context/pr"), { writable: true })
  const options = { ...f.options, store: prOverlay(local, f.store), resultsOnly: true }
  await executeCachedPlan(await prepareCachePlan(f.plan, options), f.execute, options)
  assert.equal((await prepareCachePlan(f.plan, options)).executionPlan.capabilities.packageTasks, false)
  assert.ok((await prepareCachePlan(f.plan, f.options)).units.every((unit) => !unit.hit))
  rmSync(join(f.root, "packages/core/dist"), { recursive: true })
  f.put("packages/app/source.txt", "follow-up")
  f.calls.length = 0
  await executeCachedPlan(await prepareCachePlan(f.plan, options), f.execute, options)
  assert.deepEqual(f.calls, ["@test/core:build", "@test/app:build", "@test/app:test"])
  assert.ok((await prepareCachePlan(f.plan, options)).units.every((unit) => unit.hit))
  const unit = (await prepareCachePlan(f.plan, options)).units[0]
  assert.equal(await f.store.read(`results/${unit.key}.json`), null)
  await f.store.write(`failures/${unit.key}`, Buffer.from("failed"))
  assert.equal((await prepareCachePlan(f.plan, options)).units[0].hit, false)
})

test("PR-local failures override shared passes and failure-marker outages force execution", async (t) => {
  const f = fixture(t)
  await executeCachedPlan(await prepareCachePlan(f.plan, f.options), f.execute, f.options)
  const local = createStore(join(f.root, ".context/pr"), { writable: true })
  const store = prOverlay(local, f.store)
  const unit = (await prepareCachePlan(f.plan, f.options)).units[0]
  await local.write(`failures/${unit.key}`, Buffer.from("failed"))
  assert.equal((await prepareCachePlan(f.plan, { ...f.options, store })).units[0].hit, false)
  assert.equal(await store.write("artifacts/no-pr-blobs.gz", Buffer.from("forbidden")), false)
  const unavailable = { read: async () => undefined, write: async () => false }
  assert.equal(await prOverlay(local, unavailable).read("failures/unknown"), undefined)
})
