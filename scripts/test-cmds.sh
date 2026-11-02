#!/usr/bin/env bash
# Every test in the repo as one bash command per line, each runnable on its own from the repository root, for
# GNU parallel (scripts/test-all.sh) and later ci3. Every test file is a line of its own: a unit file, a chain suite
# file, a web wallet E2E test. Suites whose files share one database, the typechecks and the repository checks are one
# line each. The slowest come first, so a parallel run starts them at once.
#
#   scripts/test-cmds.sh                 every command
#   scripts/test-cmds.sh sdk e2e         only the commands containing one of these words
#   scripts/test-cmds.sh --kind unit     one kind: unit (no chain), chain (light node or L1 sim) or e2e (web wallet)
#
# Assumes a built checkout (./bootstrap.sh, the Makefile's build): a kind's commands need only what the Makefile builds
# before that kind's -tests target, and so does listing them.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

node --input-type=module - "$@" <<'EOF'
import { execFileSync, execFile } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { promisify } from "node:util"
const run = promisify(execFile)
const args = process.argv.slice(2)
const kindAt = args.indexOf("--kind")
const kind = kindAt >= 0 ? args.splice(kindAt, 2)[1] : undefined
if (kind !== undefined && !["unit", "chain", "e2e"].includes(kind)) throw new Error(`unknown --kind ${kind}`)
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
 * The package's own vitest, with one worker (an `npx` in front costs a process tree of its own), and the module cache
 * every process shares: a file is transformed once, not once per test file that imports it. No results cache
 * (--no-cache): every process would rewrite its package's one file of test durations. 60s per test and per hook:
 * vitest's defaults (5s, 10s) measure the host, not the code, when every core runs a test, and a file's first test
 * also loads what it imports. A chain suite's hooks deploy contracts and take seconds even alone: 120s.
 */
const vitest = (dir, args, timeoutMs = 60_000) =>
  `cd ${dir} && ${existsSync(`${root}/${dir}/node_modules/.bin/vitest`) ? "node_modules/.bin/vitest" : "npx vitest"} ` +
  `run --maxWorkers=1 --experimental.fsModuleCache --no-cache --testTimeout=${timeoutMs} --hookTimeout=${timeoutMs} ${args}`.trimEnd()

const slow = [] // E2E tests and chain suites: minutes each
const medium = [] // typechecks, suites, checks
const fast = [] // unit test files

if (want("unit")) {
const pkgs = JSON.parse(execFileSync("pnpm", ["-r", "ls", "--depth", "-1", "--json"], { encoding: "utf8" }))
await Promise.all(
  pkgs
    .filter((p) => p.path !== root && !p.name?.startsWith("@oxide/")) // the vendored oxide workspace runs its own CI
    .map(async (p) => {
      const dir = rel(p.path)
      const scripts = JSON.parse(readFileSync(`${p.path}/package.json`, "utf8")).scripts ?? {}
      if (scripts.typecheck) medium.push(`cd ${dir} && pnpm run typecheck`)
      if (!scripts.test) return
      if (/^(CI=true )?vitest run$/.test(scripts.test))
        for (const file of await vitestFiles(p.path)) fast.push(vitest(dir, file))
      else medium.push(`cd ${dir} && pnpm run test`)
    }),
)
}

if (want("chain")) {
// The sdk's chain suites, each file on its own light node and L1 (test/lightnode).
for (const file of await vitestFiles(`${root}/packages/sdk`, [
  "-c", "vitest.lightnode.config.ts", "--exclude", "**/*.live.test.ts", "--exclude", "test/lightnode/**",
]))
  slow.push(vitest("packages/sdk", `-c vitest.lightnode.config.ts ${file}`, 120_000))
for (const file of await vitestFiles(`${root}/packages/tooling/l2-contracts-deployer`, [
  "--config", "test/fpc/vitest.lightnode.config.ts",
]))
  slow.push(vitest("packages/tooling/l2-contracts-deployer", `--config test/fpc/vitest.lightnode.config.ts ${file}`, 120_000))
// front-core's L1 tests, each on its own in-process L1 sim.
for (const file of await vitestFiles(`${root}/packages/front-core`, ["-c", "vitest.l1.config.ts"]))
  medium.push(vitest("packages/front-core", `-c vitest.l1.config.ts ${file}`, 120_000))
}

if (want("unit")) {
// Suites whose files share one database (Postgres in a throwaway container): one command each.
const freePort = `$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')`
medium.push("pnpm --filter @obsidion/sandbox-env test:native")
medium.push("pnpm --filter @obsidion/account-service test:pg")
medium.push(`ZKMONEY_API_TEST_DB_CONTAINER=zkmoney-api-test-$$-a ZKMONEY_API_TEST_DB_PORT=${freePort} pnpm --filter @obsidion/zkmoney-api test:pg`)
medium.push(`ZKMONEY_API_TEST_DB_CONTAINER=zkmoney-api-test-$$-b ZKMONEY_API_TEST_DB_PORT=${freePort} pnpm --filter @obsidion/web-wallet test:reports`)

// Repository checks.
medium.push(
  "pnpm graph:check && node --test .github/scripts/check-manifest-factory.test.mjs " +
    ".github/scripts/publish-manifest.seed-envelope.test.mjs .github/scripts/dist-cache-keys.test.mjs " +
    "'iac/modules/app-tier/**/*.test.mjs'",
)
medium.push(
  "cd packages/web-wallet-desktop && npm run check && npm test",
)
// terraform init's working data in a directory of the command's own, not in each root under iac/.
medium.push(
  "d=$(mktemp -d) && PATH=$PWD/.test-all/bin/terraform-1.10.5:$PATH TF_DATA_DIR=$d .github/scripts/tf-check.sh; " +
    "s=$?; rm -r $d; exit $s",
)
}

if (want("e2e")) {
// The web wallet E2E suite, one test per command, each in its own in-process world.
const listed = execFileSync("npx", ["playwright", "test", "-c", "playwright.light.config.ts", "--list"], {
  cwd: `${root}/packages/web-wallet`,
  encoding: "utf8",
  env: { ...process.env, E2E_WORLD_SNAPSHOT: process.env.E2E_WORLD_SNAPSHOT ?? `${root}/.test-all/e2e-world` },
})
for (const m of listed.matchAll(/^\s+\[wallet\] › (\S+?\.spec\.ts):(\d+):\d+ › /gm))
  slow.push(
    `cd packages/web-wallet && scripts/e2e-light.sh e2e/${m[1]}:${m[2]} --workers=1 ` +
      // Each run clears its output directory at start: one per test, so runs side by side keep theirs. No HTML
      // report: every run writes the same playwright-report/, and two at once fail on each other's.
      `--output=test-results/${m[1].replace(/\W+/g, "-")}-${m[2]} --reporter=list`,
  )
}

const wanted = (cmd) => filters.length === 0 || filters.some((f) => cmd.includes(f))
// Two tests at one line run under one command.
for (const cmd of new Set([...slow, ...medium.sort(), ...fast.sort()])) if (wanted(cmd)) console.log(cmd)
EOF
