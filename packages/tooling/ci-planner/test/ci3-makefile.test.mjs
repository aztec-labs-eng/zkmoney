// ci3 Makefile generation over a synthetic package graph.
import assert from "node:assert/strict"
import { test } from "node:test"

import { packageGraph, renderMakefile, rootInputs } from "../ci3-makefile.mjs"

const pkg = (name, path, { scripts = {}, deps = [], devDeps = [], ci3 } = {}) => ({
  name,
  path,
  manifest: {
    name,
    scripts,
    dependencies: Object.fromEntries(deps.map((d) => [d, "workspace:*"])),
    devDependencies: Object.fromEntries(devDeps.map((d) => [d, "workspace:^"])),
    ...(ci3 && { ci3 }),
  },
})

const graph = [
  pkg("@x/core", "packages/core", { scripts: { build: "tsc -b", test: "node --test" } }),
  pkg("@x/oxide-build", "packages/oxide-build", {
    scripts: { build: "node build.mjs" },
    ci3: { inputs: ["^vendor/oxide$"], outputs: ["vendor/oxide/dist"] },
  }),
  pkg("@x/sdk", "packages/sdk", {
    scripts: { build: "tsc -b", test: "vitest run", typecheck: "tsc --noEmit" },
    deps: ["@x/core", "zod"],
    devDeps: ["@x/oxide-build"],
    ci3: { timeout: "900s" },
  }),
  pkg("@x/service", "packages/service", {
    scripts: { build: "tsc --noEmit", typecheck: "tsc --noEmit", test: "vitest run" },
    deps: ["@x/sdk"],
  }),
  pkg("@x/owner", "packages/ci/owner", { deps: ["@x/service"] }),
  pkg("@x/app", "packages/app", { scripts: { build: "vite build" }, deps: ["@x/core"] }),
]

const byName = (name) => packageGraph(graph).find((p) => p.name === name)

test("inputs cover the package, its workspace closure and declared extras", () => {
  const sdk = byName("@x/sdk")
  assert.deepEqual(sdk.deps, ["@x/core", "@x/oxide-build"])
  assert.deepEqual(sdk.inputs, [
    ...rootInputs,
    "^packages/core/",
    "^packages/oxide-build/",
    "^vendor/oxide$",
    "^packages/sdk/",
  ])
  assert.equal(sdk.timeout, "900s")
})

test("outputs are dist and build info, plus declared paths", () => {
  assert.deepEqual(byName("@x/core").outputs, ["packages/core/dist", "packages/core/*.tsbuildinfo"])
  assert.deepEqual(byName("@x/oxide-build").outputs, [
    "packages/oxide-build/dist",
    "packages/oxide-build/*.tsbuildinfo",
    "vendor/oxide/dist",
  ])
})

test("a typecheck identical to the build is not a separate test command", () => {
  const service = byName("@x/service")
  assert.equal(service.typecheck, false)
  assert.equal(service.test, true)
  assert.equal(byName("@x/sdk").typecheck, true)
})

test("build targets follow workspace dependencies; script-less packages are no-ops", () => {
  const makefile = renderMakefile(packageGraph(graph))
  assert.match(makefile, /^build-x-sdk: build-x-core build-x-oxide-build$/m)
  assert.match(makefile, /^build-x-owner: build-x-service\n\t@:$/m)
  assert.match(makefile, /^test-x-sdk: build-x-sdk$/m)
  assert.doesNotMatch(makefile, /^test-x-owner:/m)
  assert.doesNotMatch(makefile, /^test-x-oxide-build:/m)
})

test("a plan narrows the fast goal and leaves full complete", () => {
  const makefile = renderMakefile(packageGraph(graph), {
    buildPackages: ["@x/core", "@x/app"],
    testPackages: ["@x/service"],
  })
  assert.match(makefile, /^fast: build-x-core build-x-app test-x-service$/m)
  assert.match(makefile, /^full: build test-x-core test-x-sdk test-x-service$/m)
})

test("full builds a package that has no tests", () => {
  const makefile = renderMakefile(packageGraph(graph))
  assert.match(makefile, /^build: .*\bbuild-x-app\b/m)
  assert.match(makefile, /^full: build /m)
})

test("recipes run with pipefail, so a failing test command generator fails make", () => {
  assert.match(renderMakefile(packageGraph(graph)), /^\.SHELLFLAGS := -eo pipefail -c$/m)
})

test("a dependency cycle fails generation", () => {
  const cyclic = [
    pkg("@x/a", "packages/a", { deps: ["@x/b"] }),
    pkg("@x/b", "packages/b", { deps: ["@x/a"] }),
  ]
  assert.throws(() => packageGraph(cyclic), /package cycle/)
})
