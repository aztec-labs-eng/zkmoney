#!/usr/bin/env bash
# Every test in the repo as one bash command per line, each runnable on its own from the repository root, for
# GNU parallel (scripts/test-all.sh) and later ci3. Every test file is a line of its own: a unit file, a chain suite
# file, a web wallet E2E test. Suites whose files share one database, the typechecks and the repository checks are one
# line each. The slowest come first, so a parallel run starts them at once.
#
#   scripts/test-cmds.sh                 every command
#   scripts/test-cmds.sh sdk e2e         only the commands containing one of these words
#   scripts/test-cmds.sh --kind unit     one kind: unit (no chain), chain (light node or L1 sim) or e2e (an E2E
#                                        world: the web wallet's tests and sandbox-env's sandbox suites)
#   scripts/test-cmds.sh --kind v5       the v5 migration suite (ci-full only, never in the default listing). It
#                                        starts a local network, so its line starts with CI3's variables for its
#                                        resources, which bootstrap.sh's test_cmds joins to the hash
#   scripts/test-cmds.sh --kind app      the app e2e suites moved from Oxide and the relayer's and app-client's anvil
#                                        suites (ci-full only, never in the default listing), each on its own anvil in a
#                                        container of its own
#
# Assumes a built checkout (./bootstrap.sh, the Makefile's build): a kind's commands need only what the Makefile builds
# before that kind's -tests target, and so does listing them.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

node --input-type=module - "$@" <<'EOF'
import { execFileSync, execFile } from "node:child_process"
import { readFileSync } from "node:fs"
import { promisify } from "node:util"
const run = promisify(execFile)
const args = process.argv.slice(2)
const kindAt = args.indexOf("--kind")
const kind = kindAt >= 0 ? args.splice(kindAt, 2)[1] : undefined
if (kind !== undefined && !["unit", "chain", "e2e", "v5", "app"].includes(kind))
  throw new Error(`unknown --kind ${kind}`)
const want = (k) => kind === undefined || kind === k
const filters = args
const root = process.cwd()
const rel = (p) => p.slice(root.length + 1)

/** A package's test files under one vitest config, as that config selects them. */
async function vitestFiles(dir, args = []) {
  const { stdout } = await run("npx", ["vitest", "list", "--filesOnly", ...args], {
    cwd: dir,
    maxBuffer: 64 << 20,
    env: { ...process.env, CI: "true" },
  })
  return stdout.split("\n").map((l) => l.trim()).filter((l) => /\.(test|spec)\.[cm]?[jt]sx?$|\.e2e\.ts$/.test(l))
}

/**
 * A package's test as scripts/run_test.sh runs it: a test file (under the package's own runner where it has one, which
 * picks the config and timeout; scripts/run_vitest.sh holds the flags every file runs with), or a package.json script.
 */
const runTest = (dir, arg) => `scripts/run_test.sh ${dir} ${arg}`

const slow = [] // E2E tests and chain suites: minutes each
const medium = [] // typechecks, suites, checks
const fast = [] // unit test files

if (want("unit")) {
const pkgs = JSON.parse(execFileSync("pnpm", ["-r", "ls", "--depth", "-1", "--json"], { encoding: "utf8" }))
await Promise.all(
  pkgs
    .filter((p) => p.path !== root && !p.name?.startsWith("@oxide/")) // the vendored oxide workspace runs its own CI
    // app-e2e reads Oxide's e2e harness, which only app-deps builds, so the app kind lists its typecheck.
    .filter((p) => p.name !== "@obsidion/app-e2e")
    .map(async (p) => {
      const dir = rel(p.path)
      const scripts = JSON.parse(readFileSync(`${p.path}/package.json`, "utf8")).scripts ?? {}
      if (scripts.typecheck) medium.push(runTest(dir, "typecheck"))
      if (!scripts.test) return
      if (/^(CI=true )?vitest run$/.test(scripts.test))
        for (const file of await vitestFiles(p.path)) fast.push(runTest(dir, file))
      else medium.push(runTest(dir, "test"))
    }),
)
}

if (want("chain")) {
// The sdk's chain suites, each file on its own light node and L1 (test/lightnode).
for (const file of await vitestFiles(`${root}/packages/sdk`, [
  "-c", "vitest.lightnode.config.ts", "--exclude", "**/*.live.test.ts", "--exclude", "test/lightnode/**",
]))
  slow.push(runTest("packages/sdk", file))
for (const file of await vitestFiles(`${root}/packages/tooling/l2-contracts-deployer`, [
  "--config", "test/fpc/vitest.lightnode.config.ts",
]))
  slow.push(runTest("packages/tooling/l2-contracts-deployer", file))
// front-core's L1 tests, each on its own in-process L1 sim.
for (const file of await vitestFiles(`${root}/packages/front-core`, ["-c", "vitest.l1.config.ts"]))
  medium.push(runTest("packages/front-core", file))
// front-core's sandbox E2E suites that run on a light node of their own (vitest.e2e.light.config.ts). The others
// still need what the light node lacks: the config service and relayer, a v5 generation.
for (const file of ["fakeL2", "requestMetaFulfillment", "webWalletTransferScan", "metadataSettlement", "onchainRequests", "reorg"])
  slow.push(runTest("packages/front-core", `test/e2e/${file}.e2e.ts`))
// The metadata settlement suite's two-rollup modes, on the light world's second rollup: one command each, as each
// spends most of a minute verifying refund proofs in the L1 sim.
for (const mode of ["two-rollup-frozen", "two-rollup-deposits"])
  slow.push(
    `METADATA_TWO_ROLLUP=1 ${runTest("packages/front-core", "test/e2e/metadataSettlement.e2e.ts")} -t ${mode}`,
  )
}

if (want("unit")) {
// Suites whose files share one database (Postgres in a throwaway container, or PGlite): one command each.
medium.push(runTest("packages/tooling/sandbox-env", "test:native"))
medium.push(runTest("packages/backend/account-service", "test:pg"))
medium.push(runTest("packages/backend/zkmoney-api", "test:pg"))
medium.push(runTest("packages/web-wallet", "test:reports"))

// The web wallet's QR scanner card, under its own vitest config.
medium.push(runTest("packages/web-wallet", "test/browser/scanQrCard.browser.tsx"))
// The web wallet's browser checks: passkeys over the related origins, and RainbowKit above the native sheets.
for (const check of ["test:passkey-rp-browser", "test:wallet-modal"]) medium.push(runTest("packages/web-wallet", check))
// The phone header's glass against real layout (ZKM-2162), on a Vite server and Chromium in a container with only
// loopback, as the E2E tests run.
medium.push(`:ISOLATE=1 ${runTest("packages/web-wallet", "test/browser/shellHeader.browser.mjs")}`)
// The page behind an open sheet against a scroll bar that takes room (ZKM-2181), the same way.
medium.push(`:ISOLATE=1 ${runTest("packages/web-wallet", "test/browser/sheetScrollLock.browser.mjs")}`)
// The mobile page's encrypted stores in Chromium (WebKit runs by hand: CI's image has no WebKit).
medium.push(runTest("packages/mobile-engine", "test:browser"))

// The L1 contracts' forge suite, and their format and generated-test checks, on Foundry as sandbox-env's test:native.
medium.push(runTest("packages/l1-contracts", "test:forge"), runTest("packages/l1-contracts", "check:forge"))

// wallet-features bundled with Metro and compiled with hermesc, as the React Native app runs it. hermesc ships no Linux
// arm64 build, so such a host leaves the check out; run there by hand, the script says why it can't.
if (process.platform !== "linux" || process.arch === "x64")
  medium.push(runTest("packages/wallet-features", "test:hermes"))

// The desktop app's own checks, and the repository's (scripts/run_test.sh).
medium.push(runTest("packages/web-wallet-desktop", "check"), runTest("packages/web-wallet-desktop", "test"))
// The mobile app and its design system, outside the workspace: their tests need no install, and
// packages/design/mobile/design.test.ts holds the design system to the app's versions and fonts.
medium.push(runTest("packages/mobile", "test"), runTest("packages/design/mobile", "test"))
for (const check of ["graph-check", "tf-check", "stand-ins-only"]) medium.push(`scripts/run_test.sh ${check}`)
// The debt check's result depends on the branch it compares against, not only on the tree, so CI3
// never serves it from its test cache: a command whose text holds disabled-cache always runs.
medium.push("CI3_CACHE=disabled-cache scripts/run_test.sh debt-check")
}

if (want("e2e")) {
// The web wallet E2E suite, one test per command, each in its own in-process world. Each runs in a container with only
// loopback (CI3's ISOLATE=1): Chromium aborts in-flight requests with ERR_NETWORK_CHANGED whenever a Docker network
// appears or goes on the host.
const listed = execFileSync("npx", ["playwright", "test", "-c", "playwright.light.config.ts", "--list"], {
  cwd: `${root}/packages/web-wallet`,
  encoding: "utf8",
  env: { ...process.env, E2E_WORLD_SNAPSHOT: process.env.E2E_WORLD_SNAPSHOT ?? `${root}/.test-all/e2e-world` },
})
for (const m of listed.matchAll(/^\s+\[wallet\] › (\S+?\.spec\.ts):(\d+):\d+ › /gm))
  slow.push(`:ISOLATE=1:CPUS=4:TMPFS_SIZE=4g ${runTest("packages/web-wallet", `e2e/${m[1]}:${m[2]}`)}`)
// sandbox-env's sandbox suites, each file in an E2E world of its own.
for (const file of await vitestFiles(`${root}/packages/tooling/sandbox-env`, ["-c", "vitest.world.config.ts"]))
  slow.push(runTest("packages/tooling/sandbox-env", file))
}

if (kind === "v5")
  // Its own container's local network: the one test not limited to stand-ins (scripts/stand-ins-only.sh).
  slow.push(`:CPUS=16:TIMEOUT=1800s scripts/run_test.sh packages/front-core v5-migration`)

if (kind === "app") {
  medium.push(runTest("packages/app-e2e", "typecheck"))
  // Each suite starts its own anvil and Aztec node on loopback, so it runs apart from the stand-ins. The resolver
  // gateway's suite runs beside a disposable Valkey, as one compose project of its own (scripts/valkey-suite.sh).
  for (const file of await vitestFiles(`${root}/packages/app-e2e`))
    slow.push(
      file === "src/resolver_service.test.ts"
        ? `:CPUS=8:TIMEOUT=1800s ${runTest("packages/app-e2e", file)}`
        : `:ISOLATE=1:CPUS=8:MEM=32g:TMPFS_SIZE=8g:TIMEOUT=1800s ${runTest("packages/app-e2e", file)}`,
    )
  // The suites on the light node: an in-process Aztec node and L1 sim, with no anvil.
  for (const file of await vitestFiles(`${root}/packages/app-e2e`, ["-c", "vitest.light.config.ts"]))
    slow.push(runTest("packages/app-e2e", file))
  // The inter-rollup migration suite runs its pinned older source from the release copy that v5-deps fetched. Its
  // current-code source stages from the checkout and fetches the toolchain's solc and Barretenberg's reference strings
  // when they are not cached, so it keeps the network. One line per source in migration-lib's source list, so the
  // sources run side by side: in one line they ran one after the other and the suite took the run's last 13-18 min.
  const migrationSources = JSON.parse(readFileSync(`${root}/packages/migration-lib/migration/sources.json`, "utf8"))
  for (const { id } of migrationSources.sources)
    slow.push(
      `:ISOLATE=1:NET=1:CPUS=8:MEM=32g:TMPFS_SIZE=8g:TIMEOUT=3600s OXIDE_MIGRATION_SOURCES=${id} ${runTest("packages/app-e2e", "src/inter_rollup.migration.ts")}`,
    )
  // The relayer's and app-client's suites that start their own anvil, on the toolchain's anvil as the suites above.
  for (const pkg of ["packages/backend/oxide-relayer", "packages/app-client"])
    for (const file of await vitestFiles(`${root}/${pkg}`, ["-c", "vitest.anvil.config.ts"]))
      medium.push(`:ISOLATE=1:CPUS=4:TIMEOUT=900s ${runTest(pkg, file)}`)
}

const wanted = (cmd) => filters.length === 0 || filters.some((f) => cmd.includes(f))
// Two tests at one line run under one command.
for (const cmd of new Set([...slow, ...medium.sort(), ...fast.sort()])) if (wanted(cmd)) console.log(cmd)
EOF
