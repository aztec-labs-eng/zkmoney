import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"

import { markerPath, runCachedTests, testCacheKey, trackedEntries } from "./ci-test-cache.mjs"

const project = (name, path, dependencies = {}) => ({
  name,
  path,
  manifest: { name, dependencies },
})
const projects = [
  project("@x/core", "packages/core"),
  project("@x/sdk", "packages/sdk", { "@x/core": "workspace:*" }),
  project("@x/web", "packages/web"),
  project("@x/backend", "packages/backend"),
  project("@x/account", "packages/backend/account", { "@x/core": "workspace:*" }),
]
const tasks = [
  { package: "@x/core", path: "packages/core", command: "node --test" },
  { package: "@x/sdk", path: "packages/sdk", command: "vitest run" },
  { package: "@x/web", path: "packages/web", command: "vitest run" },
]
const entries = [
  "package.json",
  "pnpm-lock.yaml",
  "scripts/run-ci-plan.mjs",
  "iac/secrets/manifest.json",
  "docs/README.md",
  "vendor/oxide",
  "packages/mobile/wallet-mobile/src/app.ts",
  "packages/core/package.json",
  "packages/core/src/index.ts",
  "packages/sdk/package.json",
  "packages/sdk/test/sdk.test.ts",
  "packages/web/package.json",
  "packages/web/test/web.test.ts",
  "packages/backend/package.json",
  "packages/backend/src/app.ts",
  "packages/backend/account/package.json",
  "packages/backend/account/test/account.test.ts",
].map((path, index) => ({
  path,
  mode: path === "vendor/oxide" ? "160000" : "100644",
  oid: `${index + 1}`.padStart(40, "0"),
}))
const runtime = { platform: "linux", arch: "x64", nodeVersion: "v22.1.0" }
const key = (task, files = entries, machine = runtime) =>
  testCacheKey(task, projects, files, machine)
const changed = (path) =>
  entries.map((entry) => (entry.path === path ? { ...entry, oid: "f".repeat(40) } : entry))

test("tracked index entries retain the file mode, blob and gitlink pin", () => {
  assert.deepEqual(
    trackedEntries("100644 abc 0\tpackages/core/package.json\0" + "160000 def 0\tvendor/oxide\0"),
    [
      { mode: "100644", oid: "abc", path: "packages/core/package.json" },
      { mode: "160000", oid: "def", path: "vendor/oxide" },
    ],
  )
})

test("keys follow the package dependency closure without absorbing sibling packages", () => {
  assert.notEqual(key(tasks[1], changed("packages/core/src/index.ts")), key(tasks[1]))
  assert.equal(key(tasks[2], changed("packages/core/src/index.ts")), key(tasks[2]))
  assert.notEqual(key(tasks[1], changed("packages/sdk/test/sdk.test.ts")), key(tasks[1]))
  assert.equal(key(tasks[0], changed("packages/sdk/test/sdk.test.ts")), key(tasks[0]))
  assert.equal(key(tasks[1], changed("packages/web/test/web.test.ts")), key(tasks[1]))
  assert.equal(
    key(
      { package: "@x/backend", path: "packages/backend", command: "vitest run" },
      changed("packages/backend/account/test/account.test.ts"),
    ),
    key({ package: "@x/backend", path: "packages/backend", command: "vitest run" }),
  )
})

test("shared tooling, Oxide pin, command and Node platform invalidate a passing test", () => {
  for (const path of [
    "pnpm-lock.yaml",
    "scripts/run-ci-plan.mjs",
    "iac/secrets/manifest.json",
    "docs/README.md",
    "vendor/oxide",
  ]) {
    assert.notEqual(key(tasks[1], changed(path)), key(tasks[1]), path)
  }
  assert.equal(key(tasks[1], changed("packages/mobile/wallet-mobile/src/app.ts")), key(tasks[1]))
  assert.notEqual(key({ ...tasks[1], command: "vitest run --pool=forks" }), key(tasks[1]))
  assert.notEqual(key(tasks[1], entries, { ...runtime, nodeVersion: "v22.2.0" }), key(tasks[1]))
  assert.throws(
    () =>
      key(
        tasks[1],
        entries.filter(({ path }) => path !== "packages/sdk/package.json"),
      ),
    /no tracked manifest/,
  )
})

test("exact validated hits skip tests; misses run together and save only passing markers", async () => {
  const repoRoot = mkdtempSync(join(tmpdir(), "test-cache-"))
  try {
    const calls = { run: [], saved: [] }
    const cache = {
      restoreCache: async ([path], cacheKey) => {
        if (path !== markerPath(tasks[0].package)) return undefined
        const absolute = join(repoRoot, path)
        mkdirSync(dirname(absolute), { recursive: true })
        writeFileSync(absolute, JSON.stringify({ key: cacheKey, package: tasks[0].package }))
        return cacheKey
      },
      saveCache: async ([path], cacheKey) => {
        const marker = JSON.parse(readFileSync(join(repoRoot, path), "utf8"))
        assert.equal(marker.key, cacheKey)
        calls.saved.push(marker.package)
      },
    }
    await runCachedTests(tasks, {
      projects,
      repoRoot,
      entries,
      cache,
      run: async (misses) => calls.run.push(misses.map((task) => task.package).sort()),
      log: () => {},
    })
    assert.deepEqual(calls.run, [["@x/sdk", "@x/web"]])
    assert.deepEqual(calls.saved.sort(), ["@x/sdk", "@x/web"])
  } finally {
    rmSync(repoRoot, { recursive: true, force: true })
  }
})

test("a failing test batch saves no passing markers", async () => {
  const repoRoot = mkdtempSync(join(tmpdir(), "test-cache-"))
  try {
    let saves = 0
    await assert.rejects(
      runCachedTests(tasks, {
        projects,
        repoRoot,
        entries,
        cache: { restoreCache: async () => undefined, saveCache: async () => saves++ },
        run: async () => {
          throw new Error("test failed")
        },
        log: () => {},
      }),
      /test failed/,
    )
    assert.equal(saves, 0)
  } finally {
    rmSync(repoRoot, { recursive: true, force: true })
  }
})

test("an unavailable index or unverified cache entry runs the selected test", async () => {
  const repoRoot = mkdtempSync(join(tmpdir(), "test-cache-"))
  try {
    const runs = []
    const cache = {
      restoreCache: async (_paths, cacheKey) => `${cacheKey}-prefix-match`,
      saveCache: async () => {},
    }
    await runCachedTests([tasks[0]], {
      projects,
      repoRoot,
      cache,
      run: async (misses) => runs.push(misses.map((task) => task.package)),
      log: () => {},
    })
    await runCachedTests([tasks[0]], {
      projects,
      repoRoot,
      entries,
      cache,
      run: async (misses) => runs.push(misses.map((task) => task.package)),
      log: () => {},
    })
    assert.deepEqual(runs, [["@x/core"], ["@x/core"]])
  } finally {
    rmSync(repoRoot, { recursive: true, force: true })
  }
})
