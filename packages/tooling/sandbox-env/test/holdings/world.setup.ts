import { existsSync } from "node:fs"
import { join } from "node:path"
import { sharedProgress } from "@obsidion/e2e-harness/suite-client"
import { afterAll } from "vitest"
import { startE2EWorld } from "../../scripts/e2e-world/world.js"

const BLOCK_MS = 10_000

const snapshot = process.env.E2E_WORLD_SNAPSHOT
if (!snapshot || !existsSync(join(snapshot, "world")))
  throw new Error(`no world snapshot at ${snapshot ?? "E2E_WORLD_SNAPSHOT"}: \`make e2e-world\``)
const world = await startE2EWorld(snapshot)
Object.assign(process.env, world.env, { CONFIG_PROFILE_URL: world.env.E2E_PROFILE_URL })

let failed: unknown
let mining: Promise<void> | undefined
const ticker = setInterval(() => {
  mining ??= sharedProgress()
    .catch((error: unknown) => {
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
