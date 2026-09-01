/**
 * Chain control for the e2e, over the sandbox node's debug JSON-RPC namespace.
 *
 * `aztec start --local-network` registers its RPC handlers with `debug: true`, so the node on 8080
 * serves `nodeDebug_*` alongside `node_*`. Block production and chain time become states the test
 * sets rather than durations it waits out — no tx to submit, no wallet to boot, no subprocess.
 *
 * Mining still advances the chain clock by one slot per block; see {@link CHAIN_SECONDS_PER_BLOCK}.
 * What changes is that the amount is known and requested, instead of arriving as a side effect of
 * however many txs a helper happened to send.
 */

const NODE_URL = process.env.AZTEC_NODE_URL ?? "http://localhost:8080"

/**
 * Chain seconds one mined block costs — one slot on the local network. Measured against a running
 * sandbox, not assumed.
 *
 * Blocks are near-free in wall time but never free in chain time, and the App Attest FPC rejects a
 * quote once the chain clock crosses UTC midnight. So mine what a step needs and no more: a poll
 * that mines every couple of seconds will drift the chain by hours over a suite run.
 */
export const CHAIN_SECONDS_PER_BLOCK = 72

async function nodeDebug(method: string, params: unknown[] = []): Promise<void> {
  const res = await fetch(NODE_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: `nodeDebug_${method}`, params }),
  })
  if (!res.ok) {
    throw new Error(`nodeDebug_${method} on ${NODE_URL}: HTTP ${res.status} ${await res.text()}`)
  }
  const body = (await res.json()) as { error?: { message?: string } }
  if (body.error) {
    // Both calls need the automine sequencer `--local-network` runs; say so, because the failure
    // otherwise reads as a transport problem.
    throw new Error(
      `nodeDebug_${method} on ${NODE_URL}: ${body.error.message ?? JSON.stringify(body.error)} ` +
        `(needs a node started with --local-network)`,
    )
  }
}

/** Mines `count` empty L2 blocks, so pending L1→L2 messages ripen. */
export async function mineBlocks(count = 1): Promise<void> {
  for (let i = 0; i < count; i++) {
    // The debug builder loses a race with the automine sequencer now and then ("buildEmptyBlock:
    // runBuild returned undefined"); one block later it wins, so retry briefly before failing.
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

/**
 * Advances L1 and L2 time by at least `seconds` and mines the block carrying it — for driving a
 * deadline (a paylink claim window) past expiry without depending on how much clock a mined block
 * happens to move.
 */
export async function warpChainBy(seconds: number): Promise<void> {
  await nodeDebug("warpL2TimeAtLeastBy", [seconds])
}
