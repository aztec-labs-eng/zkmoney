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

import { fixtureRequest, sharedProgress, sharedStack } from "@obsidion/e2e-harness/suite-client"

/** Read per call: a per-test world (support/test.ts) sets it after this module loads. */
export const nodeUrl = () => process.env.AZTEC_NODE_URL ?? "http://localhost:8080"

/**
 * How often a paced miner mines, and the budget it spends from.
 *
 * Day-scoped values are derived from either clock (`epochDay` over chain time for SIPA addresses,
 * over wall time for paylink keys), so a run may drift the chain about {@link SECONDS_IN_DAY} before
 * the two can disagree — roughly 1200 blocks at
 * {@link CHAIN_SECONDS_PER_BLOCK}. A shard mining every two seconds for twenty minutes spends
 * about half of that, which leaves room for a retry but not for much more. Raise this before
 * lengthening a suite, and remember that repeats draw on the same budget.
 */
export const CHAIN_MINE_INTERVAL_MS = 2_000

/**
 * Waiting on a chain-driven phase change — the wallet's sweep request, the relayer's sweep, and the
 * L1→L2 credit ripening in a mined block. The interval is wide on purpose: each mined block costs a
 * slot of chain time ({@link CHAIN_SECONDS_PER_BLOCK}), so a tight poll would warp the chain by
 * hours over a suite run and walk the chain into the next UTC day.
 */
export const CHAIN_POLL = { timeout: 180_000, intervals: [CHAIN_MINE_INTERVAL_MS] }

/**
 * For a predicate that only reads. Reading costs no chain time, so there is nothing to ration and
 * no reason to learn about a phase change up to ten seconds after it happened.
 */
export const CHAIN_READ_POLL = { timeout: 180_000, intervals: [1_000] }

/**
 * Mine on {@link CHAIN_POLL}'s cadence while the caller is polled on a fast one. A block costs a
 * slot of chain time and the day budget is finite, so the pacing belongs on the mining, not on
 * the read that happens to sit beside it.
 */
export function pacedMiner(): () => Promise<void> {
  let last = 0
  return async () => {
    if (Date.now() - last < CHAIN_MINE_INTERVAL_MS) return
    last = Date.now()
    await mineBlocks(1)
  }
}

/**
 * Chain seconds one mined block costs — one slot on the local network. Measured against a running
 * sandbox, not assumed.
 *
 * Blocks are near-free in wall time but never free in chain time, and every block pushes the chain
 * clock further from wall time. So mine what a step needs and no more: a poll
 * that mines every couple of seconds will drift the chain by hours over a suite run.
 */
export const CHAIN_SECONDS_PER_BLOCK = 72

const SECONDS_IN_DAY = 86_400

/**
 * The sequencer refuses an empty block while it is already building one. The chain advances
 * either way, which is all a caller of {@link mineBlocks} wants, so this is a no-op and not a
 * failure — a poll that mines between reads must not die because a real block got there first.
 */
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
    // Both calls need the automine sequencer `--local-network` runs; say so, because the failure
    // otherwise reads as a transport problem.
    throw new Error(
      `nodeDebug_${method} on ${nodeUrl()}: ${body.error.message ?? JSON.stringify(body.error)} ` +
        `(needs a node started with --local-network)`,
    )
  }
}

/** Mines `count` empty L2 blocks, so pending L1→L2 messages ripen. */
export async function mineBlocks(count = 1): Promise<void> {
  if (sharedStack()) return sharedProgress(count)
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
  if (sharedStack()) {
    await fixtureRequest("warp", { seconds })
    return
  }
  await nodeDebug("warpL2TimeAtLeastBy", [seconds])
}

/** The newest L2 block, and the newest final one. */
async function chainTips(): Promise<{ latest: number; finalized: number }> {
  const res = await fetch(nodeUrl(), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "node_getChainTips", params: [] }),
  })
  const { result } = (await res.json()) as {
    result: { proposed: { number: number }; finalized: { block: { number: number } } }
  }
  return { latest: result.proposed.number, finalized: result.finalized.block.number }
}

/**
 * Advances the chains a day and returns its first block. A warp finalizes no block and the PXE
 * refuses a day-old block that is not final, so this mines every block so far to finality first.
 */
export async function warpChainByDay(): Promise<number> {
  const { latest } = await chainTips()
  while ((await chainTips()).finalized < latest) await mineBlocks(10)
  await warpChainBy(SECONDS_IN_DAY)
  return (await chainTips()).latest
}

/** Advances L1 and L2 time to at least `unixSeconds` — see {@link ./global-setup.ts}. */
export async function warpChainTo(unixSeconds: number): Promise<void> {
  if (sharedStack()) throw new Error("Shared chain time is initialized once by its host")
  await nodeDebug("warpL2TimeAtLeastTo", [unixSeconds])
}
