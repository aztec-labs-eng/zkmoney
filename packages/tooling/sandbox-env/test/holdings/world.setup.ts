// Runs a sandbox suite in an E2E world of its own (`scripts/e2e-world`): the world's services, in
// this process, stand in for the running sandbox's.
import { existsSync } from "node:fs"
import { join } from "node:path"
import { sharedProgress } from "@obsidion/e2e-harness/suite-client"
import { afterAll } from "vitest"
import { startE2EWorld } from "../../scripts/e2e-world/world.js"

// The sandbox block driver's cadence. Each block is a slot later on the chain's clock, so a faster
// one runs that clock further ahead of the wall's.
const BLOCK_MS = 10_000

const snapshot = process.env.E2E_WORLD_SNAPSHOT
if (!snapshot || !existsSync(join(snapshot, "world")))
  throw new Error(`no world snapshot at ${snapshot ?? "E2E_WORLD_SNAPSHOT"}: \`make e2e-world\``)
const world = await startE2EWorld(snapshot)
// The coordinator's client reads the world from the environment.
Object.assign(process.env, world.env, { CONFIG_PROFILE_URL: world.env.E2E_PROFILE_URL })

// A world mines an L2 block only for a tx; the sandbox's block driver mines them on a timer.
let failed: unknown
let mining: Promise<void> | undefined
const ticker = setInterval(() => {
  mining ??= sharedProgress()
    .catch((error: unknown) => {
      // Said at once: the suite's own waits would only time out, long after.
      console.error("the world mined no block:", error)
      failed = error
      clearInterval(ticker)
    })
    .finally(() => void (mining = undefined))
}, BLOCK_MS)

afterAll(async () => {
  clearInterval(ticker)
  await mining
  await world.stop()
  if (failed) throw failed
})
