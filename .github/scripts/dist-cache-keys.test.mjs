// A dist cache hit skips the build, so a key that omits a compiler input restores output compiled
// under different settings. These tests hold every cached `packages/*/dist` to naming the tsconfig
// that produces it plus the root and strictness tsconfigs each package extends.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { test } from "node:test"
import { oxideBuildPaths } from "./oxide-build-cache.mjs"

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

test("the sdk dist cache is keyed on the tsconfigs that compile it", () => {
  const source = action("build-dist-chain")
  const key = cacheKey(source)
  const sdkKey = key.slice(key.indexOf("'sdk-build-"))
  assertKeyedOnTsconfigs(sdkKey, cachedPackages(cachePaths(source), "sdk"))
})

test("the web dist cache is keyed on the tsconfigs that compile it", () => {
  const source = action("build-dist-chain")
  const key = cacheKey(source)
  const webKey = key.slice(key.indexOf("'web-deps-"), key.indexOf("'sdk-build-"))
  assertKeyedOnTsconfigs(webKey, cachedPackages(cachePaths(source), "web"))
})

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

const oxidePackages = () => {
  const build = readFileSync(`${repoRoot}packages/oxide-build/scripts/build-oxide-tee.mjs`, "utf8")
  const packages = [.../const PACKAGES = \[([^\]]*)\]/.exec(build)[1].matchAll(/"([\w-]+)"/g)].map(
    (match) => match[1],
  )
  assert.ok(packages.includes("oxide-client"), "the build's PACKAGES list was not found")
  return packages
}

test("the independent and preview caches cover every vendored Oxide package", () => {
  for (const paths of [
    oxideBuildPaths,
    cachePaths(action("setup-web-wallet-preview-deps")).map((line) => line.trim()),
  ]) {
    for (const pkg of oxidePackages()) {
      assert.ok(paths.includes(`vendor/oxide/yarn-project/${pkg}/dest`), `${pkg} is not cached`)
    }
  }
  assert.ok(
    oxideBuildPaths.includes("vendor/oxide/dist/l1_contracts"),
    "pin stamp and Forge outputs",
  )
  assert.ok(oxideBuildPaths.includes("vendor/oxide/l1-contracts/node_modules"), "Yarn sentinel")
  assert.ok(
    oxideBuildPaths.includes("vendor/oxide/yarn-project/l1-contracts/src/abis"),
    "generated ABIs",
  )
  assert.ok(
    !oxideBuildPaths.some((path) => path.includes("noir-projects")),
    "refunds stay separate",
  )
})

test("the Oxide cache uses exact build inputs and saves only after the adapter succeeds", () => {
  const source = action("cache-oxide-build")
  const key = cacheKey(source)
  for (const input of [
    "inputs.oxide-sha",
    "runner.os",
    "runner.arch",
    "steps.config.outputs.node-abi",
    "packages/oxide-build/package.json",
    "packages/oxide-build/scripts/build-oxide-tee.mjs",
    "pnpm-lock.yaml",
    ".github/scripts/install-foundry.sh",
    ".github/scripts/oxide-build-cache.mjs",
    ".github/actions/cache-oxide-build/action.yml",
  ]) {
    assert.ok(key.includes(input), `${input} is missing from the Oxide cache key`)
  }
  assert.doesNotMatch(source, /restore-keys:/, "partial hits cannot make outputs current")
  assert.match(
    source,
    /if: steps.cache.outputs.cache-hit == 'true'\s+shell: bash\s+run: node \.github\/scripts\/oxide-build-cache.mjs refresh/,
  )
  const prepare = source.indexOf("run: node packages/oxide-build/scripts/build-oxide-tee.mjs")
  const save = source.indexOf("uses: actions/cache/save@")
  assert.ok(prepare >= 0 && save > prepare, "a failed build must prevent saving the cache")
  assert.equal((source.match(/path: \$\{\{ steps.config.outputs.paths \}\}/g) ?? []).length, 2)
  assert.match(source, /key: \$\{\{ steps.cache.outputs.cache-primary-key \}\}/)
})

test("wallet dist and Oxide caches can miss independently", () => {
  const source = action("build-dist-chain")
  assert.ok(
    !cachePaths(source).some((path) => path.includes("vendor/oxide")),
    "no overlapping outputs",
  )
  const prepare = source.indexOf("- uses: ./.github/actions/cache-oxide-build")
  assert.ok(prepare > source.indexOf("key:"), "restore wallet outputs before preparing Oxide")
  assert.ok(prepare < source.indexOf("run: pnpm build:sdk"))
  assert.ok(prepare < source.indexOf("run: pnpm build:web-deps"))
  assert.match(source, /\n    - uses: \.\/\.github\/actions\/cache-oxide-build\n/)

  for (const [file, command] of [
    ["ci-packages.yml", "pnpm ci:run-plan"],
    ["ci-postgres.yml", "pnpm --filter '@obsidion/account-service...'"],
  ]) {
    const workflow = readFileSync(`${repoRoot}.github/workflows/${file}`, "utf8")
    const restore = workflow.indexOf("uses: ./.github/actions/cache-oxide-build")
    assert.ok(
      restore >= 0 && restore < workflow.indexOf(command),
      `${file} must prepare Oxide first`,
    )
  }
})

test("an exact restore survives fresh checkout mtimes and repeated adapter invocations", (t) => {
  const root = mkdtempSync(join(tmpdir(), "oxide-cache-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const write = (path, content, options) => {
    const target = join(root, path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, content, options)
    return target
  }
  const buildPath = write("packages/oxide-build/scripts/build-oxide-tee.mjs", "")
  copyFileSync(`${repoRoot}packages/oxide-build/scripts/build-oxide-tee.mjs`, buildPath)
  const pin = "a".repeat(40)
  write("vendor/oxide/dist/l1_contracts/.vendor-sha", `${pin}\n`)
  write("vendor/oxide/dist/l1_contracts/artifacts/OxidePortal.sol/OxidePortal.json", "{}")
  write("vendor/oxide/l1-contracts/node_modules/.yarn-state.yml", "")
  write("vendor/oxide/yarn-project/l1-contracts/src/abis/OxidePortal.ts", "export const abi = []")
  write(
    "vendor/oxide/yarn-project/l1-contracts/scripts/gen_abis.mjs",
    "const TARGETS = {\n  OxidePortal: {},\n};\n",
  )
  const calls = write("tsc-calls.log", "")
  write("node_modules/.bin/tsc", '#!/bin/sh\necho "$@" >> "$MOCK_TSC_CALLS"\n', { mode: 0o755 })
  const packages = oxidePackages()
  const sourceMtimes = new Map()
  for (const pkg of packages) {
    const source = write(`vendor/oxide/yarn-project/${pkg}/src/index.ts`, "export const value = 1")
    const output = write(
      `vendor/oxide/yarn-project/${pkg}/dest/nested/index.js`,
      "export const value = 1",
    )
    utimesSync(output, new Date("2000-01-01"), new Date("2000-01-01"))
    utimesSync(source, new Date("2020-01-01"), new Date("2020-01-01"))
    sourceMtimes.set(source, statSync(source).mtimeMs)
  }
  const unrelated = write("vendor/oxide/yarn-project/noir-contracts.js/dest/index.js", "")
  utimesSync(unrelated, new Date("2000-01-01"), new Date("2000-01-01"))
  const unrelatedMtime = statSync(unrelated).mtimeMs
  const runAdapter = () =>
    execFileSync(process.execPath, [buildPath], {
      cwd: root,
      env: {
        ...process.env,
        OXIDE_VENDOR_SHA: pin,
        OXIDE_REFUND_CIRCUITS: "",
        MOCK_TSC_CALLS: calls,
      },
      stdio: "pipe",
    })

  // Reproduce the redundant compilation with old cached outputs and newer checkout sources.
  runAdapter()
  assert.equal(readFileSync(calls, "utf8").trim().split("\n").length, packages.length)
  writeFileSync(calls, "")
  rmSync(join(root, "vendor/oxide/noir-projects"), { recursive: true })

  execFileSync(process.execPath, [`${repoRoot}.github/scripts/oxide-build-cache.mjs`, "refresh"], {
    cwd: root,
  })
  runAdapter()
  runAdapter()
  assert.equal(readFileSync(calls, "utf8"), "", "cache hit and sandbox startup must skip tsc")
  for (const [source, mtime] of sourceMtimes) assert.equal(statSync(source).mtimeMs, mtime)
  assert.equal(statSync(unrelated).mtimeMs, unrelatedMtime, "only cached outputs are refreshed")
  for (const circuit of [
    "frozen_notes_refund",
    "frozen_deposits_refund",
    "unprocessed_deposit_refund",
  ]) {
    const artifact = join(root, `vendor/oxide/noir-projects/${circuit}/target/${circuit}.json`)
    assert.deepEqual(
      JSON.parse(readFileSync(artifact, "utf8")),
      {},
      "missing refund stubs are prepared",
    )
  }
})
