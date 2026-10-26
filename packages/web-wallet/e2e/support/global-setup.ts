import { execFileSync } from "node:child_process"
import { existsSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { warpChainTo } from "./chain"
import { fixtureRequest, sharedStack } from "@obsidion/e2e-harness/suite-client"
import { startCoverageCollector } from "@obsidion/e2e-harness/coverage-collector"

const RELAYER_BIN = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../tooling/sandbox-env/oxide-relayer/runtime/yarn-project/oxide-relayer/dest/bin/oxide-relayer.js",
)

const pgrepMatches = (pattern: string): boolean => {
  try {
    execFileSync("pgrep", ["-f", pattern], { stdio: "ignore" })
    return true
  } catch {
    return false
  }
}

const running = () => pgrepMatches(RELAYER_BIN)
/** Its runner is alive but the built binary does not exist yet: a cold runtime build. */
const building = () => pgrepMatches("oxide-relayer/run.sh")

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/**
 * The deposit flows need a live sweeper. sandbox-up hands the relayer off still starting, so the
 * wait lands here, where it overlaps Playwright's own boot rather than the bring-up. Absent
 * runtime means a stack that never intended to run one — a wallet pointed at a shared sandbox —
 * so that is not this suite's failure to report.
 */
async function waitForRelayer(timeoutMs = 20 * 60 * 1000): Promise<void> {
  // A missing binary means either a stack that never intended a relayer — a wallet pointed at a
  // shared sandbox — or one whose runner is still building it. Only the first is ours to skip.
  if (!existsSync(RELAYER_BIN) && !building()) return
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (running()) return
    if (!existsSync(RELAYER_BIN) && !building()) {
      throw new Error("oxide relayer runner exited before its binary appeared")
    }
    await sleep(2000)
  }
  throw new Error(`oxide relayer never started (${RELAYER_BIN})`)
}

/**
 * A sandbox chain only moves its clock when a block is mined, so one that has been sitting idle is
 * behind wall clock by however long it sat. Registration then opens already dead: the claim's
 * deadline is chain time, and the wizard compares it against `Date.now()` — the wizard lands on
 * "Reservation expired" before a deposit could possibly arrive.
 *
 * Pulling the chain up to now costs one block and makes a run independent of how long the sandbox
 * has been up. A fresh sandbox (CI) is already there, so this is a no-op.
 */
export default async function globalSetup() {
  const teardown = recordCoverage()
  if (sharedStack()) {
    await fixtureRequest("health")
    return teardown
  }
  await warpChainTo(Math.floor(Date.now() / 1000))
  await waitForRelayer()
  return teardown
}

/** The runner process outlives every test, so the collector runs here and writes on teardown. */
function recordCoverage() {
  const port = Number(process.env.E2E_COVERAGE_PORT)
  const dir = process.env.E2E_REPORT_DIR
  if (!port || !dir) return undefined
  const collector = startCoverageCollector(port)
  return async () => {
    writeFileSync(`${dir}/coverage.json`, JSON.stringify(await collector.stop()))
  }
}
