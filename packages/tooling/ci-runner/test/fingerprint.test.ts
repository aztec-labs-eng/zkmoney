import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test, type TestContext } from "node:test"
import type { FingerprintOptions, Plan, Project, Script } from "../src/types.ts"
import { fingerprintUnits } from "../src/fingerprint.ts"

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "ci-fingerprints-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim()
  const write = (path: string, content: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  const project = (
    name: string,
    path: string,
    dependencies: Record<string, string> = {},
    build = "rm -rf dist && tsc -b",
  ): Project => {
    const manifest = {
      name,
      dependencies,
      scripts: { build, test: "vitest run", typecheck: "tsc --noEmit" },
    }
    write(`${path}/package.json`, JSON.stringify(manifest))
    write(`${path}/src/input.ts`, `export const value = ${JSON.stringify(name)}\n`)
    return { name, path, root: join(root, path), manifest }
  }
  const projects = [
    project("@x/core", "packages/core"),
    project("@x/sdk", "packages/sdk", { "@x/core": "workspace:*" }),
    project("@x/app", "packages/app", { "@x/sdk": "workspace:*" }, "rm -rf dist && vite build"),
    project("@x/other", "packages/other", {}, "tsc --noEmit"),
    project("@obsidion/ci-sandbox-sdk", "packages/ci/sdk", { "@x/sdk": "workspace:*" }, "custom-builder"),
  ]
  write(".gitignore", "node_modules/\ndist/\n.env\n.env.*\n!.env.example\n")
  write("package.json", '{"private":true}')
  write("pnpm-lock.yaml", "lockfileVersion: 9\n")
  write("scripts/build.ts", "console.log('build')\n")
  git("init", "--quiet")
  const commit = (...args: string[]) =>
    git(
      "-c",
      "user.name=Cache Test",
      "-c",
      "user.email=cache@example.invalid",
      "commit",
      "--quiet",
      "-m",
      "fixture",
      ...args,
    )
  git("add", ".")
  commit()
  const task = (project: Project, script: Script) => ({
    package: project.name,
    path: project.path,
    script,
    command: project.manifest.scripts![script],
  })
  const plan: Plan = {
    version: 6,
    outsideWorkspaceFiles: [],
    tasks: {
      build: projects.slice(0, 4).map((p) => task(p, "build")),
      test: [task(projects[1], "test")],
      typecheck: [task(projects[0], "typecheck")],
    },
    capabilities: { packageTasks: true, sandbox: true, sandboxSdk: true, repoChecks: true },
  }
  const options: FingerprintOptions = {
    root,
    projects,
    capabilityOwners: { sandboxSdk: "@obsidion/ci-sandbox-sdk" },
    context: {
      runtime: "linux-node22-aztec5",
      environment: "test-env-digest",
      mutableProfile: false,
    },
  }
  const units = (extra: Partial<FingerprintOptions> = {}, selected = plan) =>
    fingerprintUnits(selected, { ...options, ...extra })
  const keys = () => Object.fromEntries(units().map((unit) => [unit.id, unit.key]))
  return { root, git, write, commit, projects, plan, options, units, keys }
}

test("units preserve the full plan and declare output materialization separately", (t) => {
  const f = fixture(t)
  const before = JSON.stringify(f.plan)
  const units = f.units()
  assert.equal(JSON.stringify(f.plan), before)
  assert.deepEqual(units.find((u) => u.id === "@x/core:build")!.outputs, ["packages/core/dist"])
  assert.deepEqual(units.find((u) => u.id === "@x/other:build")!.outputs, [])
  const customPlan = structuredClone(f.plan)
  customPlan.tasks.build.push({
    package: f.projects[4].name,
    script: "build",
    command: "custom-builder",
  })
  const unknown = f.units({}, customPlan).find((u) => u.id === `${f.projects[4].name}:build`)
  assert.equal(unknown!.outputs, null)
  assert.equal(unknown!.cacheable, true)
  assert.deepEqual(f.units({ outputsByPackage: { "@x/core": ["custom/output"] } })[0].outputs, ["custom/output"])
})

test("dependency inputs propagate through dev, optional and peer edges; siblings remain independent", (t) => {
  const f = fixture(t)
  for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"] as const) {
    const sdk = f.projects[1].manifest
    for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"] as const)
      delete sdk[field]
    sdk[field] = { "@x/core": "workspace:*" }
    const before = f.keys()
    f.write("packages/core/src/input.ts", `export const changed = ${JSON.stringify(field)}\n`)
    const after = f.keys()
    assert.notEqual(after["@x/sdk:test"], before["@x/sdk:test"])
    assert.notEqual(after["capability:sandboxSdk"], before["capability:sandboxSdk"])
    assert.equal(after["@x/other:build"], before["@x/other:build"])
  }
})

test("actual uncommitted bytes, executable modes, symlinks and untracked inventory enter keys", (t) => {
  const f = fixture(t)
  let before = f.keys()["@x/core:build"]
  f.write("packages/core/src/extra.ts", "export const extra = 1\n")
  assert.notEqual(f.keys()["@x/core:build"], before)
  rmSync(join(f.root, "packages/core/src/extra.ts"))
  assert.equal(f.keys()["@x/core:build"], before)
  chmodSync(join(f.root, "packages/core/src/input.ts"), 0o755)
  assert.notEqual(f.keys()["@x/core:build"], before)
  symlinkSync("input.ts", join(f.root, "packages/core/src/link.ts"))
  before = f.keys()["@x/core:build"]
  f.write("packages/core/src/input.ts", "export const changed = true\n")
  assert.notEqual(f.keys()["@x/core:build"], before)
})

test("root, scripts and GitHub inputs invalidate every group", (t) => {
  const f = fixture(t)
  const engine = { name: "@x/ci-runner", path: "packages/tooling/ci-runner", manifest: {} }
  f.projects.push(engine)
  f.options.globalInputs = [`${engine.path}/`]
  for (const path of [
    "pnpm-lock.yaml",
    "scripts/build.ts",
    ".github/workflows/ci.yml",
    "unknown-global.txt",
    `${engine.path}/src/cache.ts`,
  ]) {
    const before = f.keys()
    f.write(path, `changed ${path}\n`)
    for (const [id, key] of Object.entries(f.keys())) assert.notEqual(key, before[id], `${path}: ${id}`)
  }
})

test("runtime and environment context enter keys; missing context and unknown inputs fail safely", (t) => {
  const f = fixture(t)
  assert.ok(f.units({ context: undefined }).every((u) => !u.cacheable && u.key))
  assert.ok(f.units({}, { ...f.plan, outsideWorkspaceFiles: ["new-script"] }).every((u) => !u.cacheable))
  assert.notEqual(
    f.units({
      context: { runtime: "other", environment: "test-env-digest", mutableProfile: false },
    })[0].key,
    f.units()[0].key,
  )
  assert.notEqual(
    f.units({ context: { ...f.options.context!, environment: "changed-digest" } })[0].key,
    f.units()[0].key,
  )
  const original = process.env.CI_FINGERPRINT_TEST_ONLY
  t.after(() => {
    if (original === undefined) delete process.env.CI_FINGERPRINT_TEST_ONLY
    else process.env.CI_FINGERPRINT_TEST_ONLY = original
  })
  const before = f.keys()
  process.env.CI_FINGERPRINT_TEST_ONLY = "ambient-change"
  assert.deepEqual(f.keys(), before)
})

test("dotenv and mutable build profiles disable the affected closure without exposing values", (t) => {
  const f = fixture(t)
  f.write("packages/other/.env.production", "TOKEN=secret-value\n")
  assert.equal(f.units().find((u) => u.id === "@x/other:build")!.cacheable, false)
  assert.equal(f.units()[0].cacheable, true)
  f.write(".env.local", "TOKEN=secret-value\n")
  assert.ok(f.units().every((u) => !u.cacheable))
  assert.ok(!JSON.stringify(f.units()).includes("secret-value"))
  rmSync(join(f.root, ".env.local"))
  rmSync(join(f.root, "packages/other/.env.production"))
  const units = f.units({
    context: {
      runtime: "linux",
      environment: "test-env-digest",
      mutableProfile: true,
    },
  })
  assert.equal(units.find((u) => u.id === "@x/app:build")!.cacheable, false)
  assert.equal(units[0].cacheable, true)
})

test("Vite build revisions include HEAD and global dirty state", (t) => {
  const f = fixture(t)
  const before = f.keys()
  f.commit("--allow-empty")
  assert.notEqual(f.keys()["@x/app:build"], before["@x/app:build"])
  assert.equal(f.keys()["@x/core:build"], before["@x/core:build"])
  const committed = f.keys()["@x/app:build"]
  f.write("packages/other/src/input.ts", "dirty unrelated package\n")
  assert.notEqual(f.keys()["@x/app:build"], committed)
})

test("missing files and unresolved workspace dependencies disable only their consumers", (t) => {
  const f = fixture(t)
  f.projects[1].manifest.dependencies!["@oxide/missing"] = "workspace:*"
  assert.equal(f.units().find((u) => u.id === "@x/sdk:test")!.cacheable, false)
  assert.equal(f.units()[0].cacheable, true)
  rmSync(join(f.root, "packages/core/src/input.ts"))
  assert.equal(f.units()[0].cacheable, false)
  assert.equal(f.units().find((u) => u.id === "@x/other:build")!.cacheable, true)
})

test("uninitialized gitlink recipe revisions are shared inputs", (t) => {
  const f = fixture(t)
  const before = f.keys()
  const revision = f.git("rev-parse", "HEAD")
  f.git("update-index", "--add", "--cacheinfo", `160000,${revision},vendor/oxide`)
  assert.notEqual(f.keys()["@x/core:build"], before["@x/core:build"])
  assert.equal(f.units()[0].cacheable, true)
})

test("initializing a clean gitlink preserves recipe keys; dirty vendor input prevents reuse", (t) => {
  const f = fixture(t)
  const revision = f.git("rev-parse", "HEAD")
  f.git("update-index", "--add", "--cacheinfo", `160000,${revision},vendor/oxide`)
  f.projects[1].manifest.dependencies!["@vendor/lib"] = "workspace:*"
  const before = f.keys()
  f.git("clone", "--quiet", "--shared", f.root, "vendor/oxide")
  f.projects.push({
    name: "@vendor/lib",
    path: "vendor/oxide/packages/lib",
    root: join(f.root, "vendor/oxide/packages/lib"),
    manifest: { name: "@vendor/lib", scripts: { build: "custom-build" } },
  })
  assert.deepEqual(f.keys(), before)
  assert.equal(f.units().find((unit) => unit.id === "@x/sdk:test")!.cacheable, true)
  f.write("vendor/oxide/packages/core/src/input.ts", "dirty source\n")
  assert.ok(f.units().every((unit) => !unit.cacheable))
})

test("declared generated vendor files preserve keys while tracked and unknown mutations disable reuse", (t) => {
  const f = fixture(t)
  const revision = f.git("rev-parse", "HEAD")
  f.git("update-index", "--add", "--cacheinfo", `160000,${revision},vendor/oxide`)
  f.git("clone", "--quiet", "--shared", f.root, "vendor/oxide")
  f.git("add", ".")
  f.commit()
  const options = {
    outputsByPackage: { "@vendor/lib": ["vendor/oxide/generated"] },
    generatedInputs: ["vendor/oxide/tsconfig.wallet-build.json"],
  }
  const before = f.units(options)
  f.write("vendor/oxide/generated/large.json", "generated output\n")
  f.write("vendor/oxide/tsconfig.wallet-build.json", "generated config\n")
  assert.deepEqual(f.units(options), before)
  f.write("vendor/oxide/packages/core/src/input.ts", "tracked source mutation\n")
  assert.ok(f.units(options).every((unit) => !unit.cacheable))
  f.write("vendor/oxide/packages/core/src/input.ts", `export const value = ${JSON.stringify("@x/core")}\n`)
  f.write("vendor/oxide/unknown.txt", "unexpected input\n")
  assert.ok(f.units(options).every((unit) => !unit.cacheable))
})
