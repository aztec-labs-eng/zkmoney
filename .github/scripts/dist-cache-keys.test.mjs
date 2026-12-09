// A dist cache hit skips the build, so a key that omits a compiler input restores output compiled
// under different settings. These tests hold every cached `packages/*/dist` to naming the tsconfig
// that produces it plus the root and strictness tsconfigs each package extends.
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { test } from "node:test"

const repoRoot = fileURLToPath(new URL("../../", import.meta.url))
const action = (name) => readFileSync(`${repoRoot}.github/actions/${name}/action.yml`, "utf8")

/** The `path: |` block entries of the first actions/cache step, one per line. */
const cachePaths = (source) => {
  const lines = source.slice(source.indexOf("path: |")).split("\n").slice(1)
  const end = lines.findIndex((line) => !/^ {10}\S/.test(line))
  return lines.slice(0, end)
}

/** The `key:` value of the first actions/cache step, up to the blank line that closes the step. */
const cacheKey = (source) => {
  const start = source.indexOf("\n", source.search(/^\s*key:/m))
  return source.slice(start, source.indexOf("\n\n", start))
}

const cachedPackages = (paths, scope) =>
  paths
    .filter((line) => (line.includes("inputs.scope == 'web'") ? scope === "web" : true))
    .map((line) => /packages\/([\w-]+)\/dist/.exec(line)?.[1])
    .filter(Boolean)

const assertKeyedOnTsconfigs = (key, packages) => {
  assert.ok(key.includes("'tsconfig.json'"), "the root tsconfig every package extends is missing")
  assert.ok(
    key.includes("'packages/lint-config/tsconfig.strict.json'"),
    "the strictness base every package extends is missing",
  )
  for (const name of packages) {
    // A package that emits from tsconfig.build.json compiles under both files.
    for (const file of ["tsconfig.json", "tsconfig.build.json"]) {
      const tsconfig = `packages/${name}/${file}`
      if (!existsSync(`${repoRoot}${tsconfig}`)) continue
      assert.ok(key.includes(`'${tsconfig}'`), `${tsconfig} is missing from the key`)
    }
  }
}

test("the web wallet preview dist cache is keyed on the tsconfigs that compile it", () => {
  const source = action("setup-web-wallet-preview-deps")
  assertKeyedOnTsconfigs(cacheKey(source), cachedPackages(cachePaths(source), "web"))
})

test("the v5 generation is verified before it can be saved to the cache", () => {
  const source = action("setup-generation-v5")
  const check = source.indexOf("run: pnpm --filter @obsidion/generation-v5 check:bundle")
  const save = source.indexOf("uses: actions/cache/save@")
  assert.ok(check >= 0 && save >= 0, "the generation check and cache save must exist")
  assert.ok(check < save, "a failed check must prevent caching the bundle")
})

// A hit skips the oxide build wholesale, so every package it compiles must come back from the cache.
test("the web wallet preview dist cache restores every vendored oxide package the build compiles", () => {
  const build = readFileSync(`${repoRoot}packages/oxide-build/scripts/build-oxide-tee.mjs`, "utf8")
  const packages = [.../const PACKAGES = \[([^\]]*)\]/.exec(build)[1].matchAll(/"([\w-]+)"/g)].map(
    (match) => match[1],
  )
  assert.ok(packages.includes("oxide-client"), "the build's PACKAGES list was not found")
  const paths = cachePaths(action("setup-web-wallet-preview-deps")).map((line) => line.trim())
  for (const pkg of packages) {
    assert.ok(
      paths.includes(`vendor/oxide/yarn-project/${pkg}/dest`),
      `setup-web-wallet-preview-deps does not cache vendor/oxide/yarn-project/${pkg}/dest`,
    )
  }
})

// A hit skips the card build too, so its output comes back, and a card pin bump or a card-build change misses.
test("the web wallet preview dist cache restores the card build and is keyed on its inputs", () => {
  const source = action("setup-web-wallet-preview-deps")
  const paths = cachePaths(source).map((line) => line.trim())
  assert.ok(
    paths.includes("vendor/zkmoney-card/packages/wallet/dist"),
    "setup-web-wallet-preview-deps does not cache vendor/zkmoney-card/packages/wallet/dist",
  )
  const key = cacheKey(source)
  for (const input of ["'vendor/zkmoney-card/**'", "'packages/card-build/scripts/**'"]) {
    assert.ok(key.includes(input), `${input} is missing from the key`)
  }
})
