import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { warpChainTo } from "./chain"
import { fixtureRequest, sharedStack } from "@obsidion/e2e-harness/suite-client"

const here = dirname(fileURLToPath(import.meta.url))
/** aztec-relay's relayer, as the sandbox runs it from the vendored build. */
const RELAYER_MAIN = resolve(
  here,
  "../../../../vendor/aztec-relay/yarn-project/relayer/dest/main.js",
)
/** What the sandbox's oxide deploy writes for the relayer it runs. */
const RELAYER_ENV = resolve(here, "../../../tooling/sandbox-env/relayer/.env.sandbox")

const pgrepMatches = (pattern: string): boolean => {
  try {
    execFileSync("pgrep", ["-f", pattern], { stdio: "ignore" })
    return true
  } catch {
    return false
  }
}

const running = () => pgrepMatches(RELAYER_MAIN)

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/**
 * The deposit flows need a relayer to run their sweeps. sandbox-up hands it off still starting, so
 * the wait lands here, where it overlaps Playwright's own boot rather than the bring-up. A stack
 * whose oxide deploy wrote no relayer configuration never intended to run one — a wallet pointed
 * at a shared sandbox — so that is not this suite's failure to report.
 */
async function waitForRelayer(timeoutMs = 20 * 60 * 1000): Promise<void> {
  if (!existsSync(RELAYER_ENV)) return
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (running()) return
    await sleep(2000)
  }
  throw new Error(`the relayer never started (${RELAYER_MAIN})`)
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
  if (sharedStack()) {
    await fixtureRequest("health")
    return
  }
  await warpChainTo(Math.floor(Date.now() / 1000))
  await waitForRelayer()
}
