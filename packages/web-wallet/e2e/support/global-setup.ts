import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { warpChainTo } from "./chain"
import { fixtureRequest, sharedStack } from "@obsidion/e2e-harness/suite-client"

const here = dirname(fileURLToPath(import.meta.url))
const RELAYER_BIN = resolve(here, "../../../backend/oxide-relayer/dist/bin/oxide-relayer.js")
const RELAYER_ENV = resolve(here, "../../../tooling/sandbox-env/oxide-relayer/.env.sandbox")

const pgrepMatches = (pattern: string): boolean => {
  try {
    execFileSync("pgrep", ["-f", pattern], { stdio: "ignore" })
    return true
  } catch {
    return false
  }
}

const running = () => pgrepMatches(RELAYER_BIN)

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

async function waitForRelayer(timeoutMs = 20 * 60 * 1000): Promise<void> {
  if (!existsSync(RELAYER_ENV)) return
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (running()) return
    await sleep(2000)
  }
  throw new Error(`oxide relayer never started (${RELAYER_BIN})`)
}

export default async function globalSetup() {
  if (sharedStack()) {
    await fixtureRequest("health")
    return
  }
  await warpChainTo(Math.floor(Date.now() / 1000))
  await waitForRelayer()
}
