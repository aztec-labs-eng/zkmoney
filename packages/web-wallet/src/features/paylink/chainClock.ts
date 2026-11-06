import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { memoryStore, type ReadonlyStore } from "@obsidion/front-core"
import type { Pace } from "@obsidion/core/cadence"
import { bestEffort } from "@obsidion/core/errors"
import { whenVisibilityChanges } from "../../platform/visibilityScheduler"

/**
 * Chain timestamps move per block, not per wall-clock second — poll the tip so time gates stay
 * honest, but no faster than the thing being read can change.
 *
 * At one second this probe is 44% of every node call an idle wallet makes, for 7% of its bytes.
 * What it feeds is a boundary crossing — a row offering Cancel until a paylink's window shuts, then
 * Reclaim — so the cost of reading late is a control that changes label a few seconds after it
 * could have. Five seconds is well inside a block on any network the wallet runs against.
 */
export const CHAIN_POLL_MS = 5000

/** A node's chain seconds, polled while watched; undefined until a read lands. */
export type ChainClock = (node: AztecNode) => ReadonlyStore<number | undefined>

/**
 * The page's clocks, one per node, so N mounted surfaces cost one poll rather than N. Keyed weakly:
 * switching network builds a new client, and its clock replaces this one rather than accumulating
 * beside it.
 */
export function chainClocks(pace: Pick<Pace, "every">): ChainClock {
  const clocks = new WeakMap<AztecNode, ReadonlyStore<number | undefined>>()
  return (node) => {
    let clock = clocks.get(node)
    if (!clock) clocks.set(node, (clock = nodeClock(node, pace)))
    return clock
  }
}

function nodeClock(node: AztecNode, pace: Pick<Pace, "every">): ReadonlyStore<number | undefined> {
  // Held only while watched: an idle clock may hold any age, and callers withhold time-gated
  // actions on `undefined` rather than acting on a timestamp that could be arbitrarily stale.
  const seconds = memoryStore<number | undefined>(undefined)
  /** Block `seconds` was read from; `null` until the first header lands. */
  let block: number | null = null
  let reading = false
  /** Counts starts, so a watch begun while a read ran gets a read of its own. */
  let starts = 0
  let watchers = 0
  let stop = () => {}

  /**
   * A block number is ~26x smaller on the wire than block data, so the tip is what gets polled and
   * the header is fetched only when it moves. Nothing is held across a change, so a fast chain
   * (several blocks per checkpoint) is reported as promptly as a slow one.
   */
  const readTip = async () => {
    // A node slower than the tick must not accumulate overlapping reads.
    if (reading) return
    reading = true
    const since = starts
    // A failed read is transient; the next tick retries.
    await bestEffort(
      "unknown",
      (async () => {
        if (Number(await node.getBlockNumber()) === block) return
        const header = (await node.getBlockData("latest"))?.header
        if (!header || watchers === 0) return
        // The header's own number, not the one probed above: a block landing between the two
        // reads would otherwise leave the clock claiming a tip it never read.
        block = Number(header.globalVariables.blockNumber)
        seconds.set(Number(header.globalVariables.timestamp))
      })(),
    )
    reading = false
    // A watch that started during this read had its own read skipped. Read for it: a signalled
    // pace reads again only on the next wake.
    if (starts !== since && watchers > 0) void readTip()
  }

  const start = () => {
    // Start cold: forgetting the block makes the first read fetch the header, so the value arrives
    // without waiting for the chain to move.
    block = null
    starts++
    void readTip()
    // Paused while the tab is hidden: the value's only consumer is a label on screen, and a read
    // on return means nothing renders against a stale tip.
    const hidden = () => document.visibilityState === "hidden"
    const stopPolling = pace.every(CHAIN_POLL_MS, () => (hidden() ? undefined : readTip()))
    // The handler also runs at once with the current state, which the read above already covers.
    let returning = false
    const stopWatching = whenVisibilityChanges({ onShow: () => void (returning && readTip()) })
    returning = true
    stop = () => {
      stopPolling()
      stopWatching()
    }
  }

  return {
    get: seconds.get,
    subscribe(listener) {
      const off = seconds.subscribe(listener)
      if (watchers++ === 0) start()
      return () => {
        off()
        if (--watchers > 0) return
        stop()
        seconds.set(undefined)
      }
    },
  }
}
