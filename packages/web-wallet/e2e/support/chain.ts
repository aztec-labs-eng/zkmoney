import { fixtureRequest, sharedProgress, sharedStack } from "@obsidion/e2e-harness/suite-client"

export const nodeUrl = () => process.env.AZTEC_NODE_URL ?? "http://localhost:8080"

export const CHAIN_MINE_INTERVAL_MS = 2_000

export const CHAIN_POLL = { timeout: 180_000, intervals: [CHAIN_MINE_INTERVAL_MS] }

export const CHAIN_READ_POLL = { timeout: 180_000, intervals: [1_000] }

export function pacedMiner(): () => Promise<void> {
  let last = 0
  return async () => {
    if (Date.now() - last < CHAIN_MINE_INTERVAL_MS) return
    last = Date.now()
    await mineBlocks(1)
  }
}

export const CHAIN_SECONDS_PER_BLOCK = 72

const BUSY_BUILDING = /runBuild returned undefined/

async function nodeDebug(method: string, params: unknown[] = []): Promise<void> {
  const res = await fetch(nodeUrl(), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: `nodeDebug_${method}`, params }),
  })
  const raw = await res.text()
  if (BUSY_BUILDING.test(raw)) return
  if (!res.ok) throw new Error(`nodeDebug_${method} on ${nodeUrl()}: HTTP ${res.status} ${raw}`)
  const body = JSON.parse(raw) as { error?: { message?: string } }
  if (body.error) {
    throw new Error(
      `nodeDebug_${method} on ${nodeUrl()}: ${body.error.message ?? JSON.stringify(body.error)} ` +
        `(needs a node started with --local-network)`,
    )
  }
}

export async function mineBlocks(count = 1): Promise<void> {
  if (sharedStack()) return sharedProgress(count)
  for (let i = 0; i < count; i++) {
    for (let attempt = 1; ; attempt++) {
      try {
        await nodeDebug("mineBlock")
        break
      } catch (e) {
        if (attempt >= 3) throw e
        await new Promise((r) => setTimeout(r, 2_000))
      }
    }
  }
}

export async function warpChainBy(seconds: number): Promise<void> {
  if (sharedStack()) {
    await fixtureRequest("warp", { seconds })
    return
  }
  await nodeDebug("warpL2TimeAtLeastBy", [seconds])
}

export async function warpChainTo(unixSeconds: number): Promise<void> {
  if (sharedStack()) throw new Error("Shared chain time is initialized once by its host")
  await nodeDebug("warpL2TimeAtLeastTo", [unixSeconds])
}
