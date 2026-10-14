/** The `nodeDebug_*` RPC of a node started with `aztec start --local-network` (its automine sequencer). */
export interface NodeDebug {
  mineBlock(): Promise<void>
  /** Synthetically proves up to the latest checkpointed checkpoint; a no-op when it is already proven. */
  prove(): Promise<void>
}

export interface ProvenTips {
  getBlockNumber(tag: "checkpointed" | "proven"): Promise<number>
}

/** The sequencer refuses an empty block while it builds one; the chain advances either way. */
const BUSY_BUILDING = /runBuild returned undefined/

export function nodeDebug(url: string): NodeDebug {
  const call = async (method: string) => {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: `nodeDebug_${method}`, params: [] }),
    })
    const raw = await res.text()
    if (BUSY_BUILDING.test(raw)) return
    const body = (res.ok ? JSON.parse(raw) : {}) as { error?: { message?: string } }
    if (!res.ok || body.error)
      throw new Error(
        `nodeDebug_${method} on ${url}: ${body.error?.message ?? `HTTP ${res.status} ${raw}`} ` +
          `(needs a node started with --local-network)`,
      )
  }
  return { mineBlock: () => call("mineBlock"), prove: () => call("prove") }
}

/**
 * Waits until `target` is in a proven block: `freeze()` snapshots the rollup's proven checkpoint, so funds are
 * refundable only once their block is proven. Mines until the block is checkpointed, then proves it.
 */
export async function waitForProvenBlock(
  node: ProvenTips,
  debug: NodeDebug,
  target: number,
  timeoutMs = 120_000,
): Promise<void> {
  const end = Date.now() + timeoutMs
  while ((await node.getBlockNumber("checkpointed")) < target) {
    if (Date.now() > end) break
    await debug.mineBlock()
  }
  while ((await node.getBlockNumber("proven")) < target) {
    if (Date.now() > end)
      throw new Error(
        `Block ${target} not proven: checkpointed ${await node.getBlockNumber("checkpointed")}, ` +
          `proven ${await node.getBlockNumber("proven")}`,
      )
    await debug.prove()
    await new Promise((done) => setTimeout(done, 250))
  }
}
