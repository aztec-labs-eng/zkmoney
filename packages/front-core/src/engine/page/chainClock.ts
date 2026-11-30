import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { WalletError } from "../errors"
import type { QueryEntry, QueryFactory } from "../runtime/query"
import type { Service } from "../runtime/service"
import { liveStore } from "../store/liveStore"
import type { ReadonlyStore } from "../store/store"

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

/** The chain's time at the tip, as a subscriber reads it. */
export interface ChainTime {
  /** The tip block's timestamp, Unix seconds. */
  seconds: number
  /**
   * How far a block's timestamp leads the device clock when it lands, in seconds. Measured on a block
   * seen landing, never on the first one a subscription reads, which may have landed a slot ago.
   */
  lead: number | undefined
}

/** The wallet node's chain time, polled while subscribed; undefined until a read lands. */
export type ChainClock = ReadonlyStore<ChainTime | undefined>

/** The tip's timestamp, Unix seconds. */
export const chainSeconds = (time: ChainTime | undefined) => time?.seconds

/** How far a landing block's timestamp leads the device clock, once measured. */
export const chainLead = (time: ChainTime | undefined) => time?.lead

interface Tip {
  block: number
  seconds: number
}

/**
 * The page's clock over its wallet's node, so N mounted surfaces cost one poll rather than N. A
 * read waits for the wallet, so a view subscribes once the wallet is built. `now` is the device
 * clock the lead is measured against, ms epoch.
 */
export function chainClock(
  query: QueryFactory,
  wallet: Pick<Service<{ node: AztecNode }>, "ready">,
  now: () => number,
): ChainClock {
  return subscribedTime(
    nodeTip(query, async (signal) => (await wallet.ready(signal)).node),
    now,
  )
}

function nodeTip(
  query: QueryFactory,
  nodeOf: (signal: AbortSignal) => Promise<AztecNode>,
): QueryEntry<Tip> {
  const tip: QueryEntry<Tip> = query<[], Tip>("chainClock", {
    /**
     * A block number is ~26x smaller on the wire than block data, so the tip is what gets polled
     * and the header is fetched only when it moves.
     */
    async load(signal) {
      const node = await nodeOf(signal)
      const block = Number(await node.getBlockNumber())
      const held = tip.get()
      // A new object, so a subscriber can tell this read from a failed one that kept the value.
      if (held.status === "ready" && held.value.block === block) return { ...held.value }
      const header = (await node.getBlockData("latest"))?.header
      if (!header) throw new WalletError("unknown", "no L2 block")
      // The header's own number, not the one probed above: a block landing between the two reads
      // would otherwise leave the clock claiming a tip it never read.
      return {
        block: Number(header.globalVariables.blockNumber),
        seconds: Number(header.globalVariables.timestamp),
      }
    },
    poll: CHAIN_POLL_MS,
  })()
  return tip
}

/**
 * The tip's time once a read lands for the current subscribers. An idle clock may hold any age,
 * and callers withhold time-gated actions on `undefined` rather than acting on it.
 */
function subscribedTime(tip: QueryEntry<Tip>, now: () => number): ChainClock {
  return liveStore<ChainTime | undefined>(undefined, {
    whileSubscribed(set) {
      tip.refresh()
      /**
       * The tip held before this subscription's own read. Every read lands a new object, so a tip
       * that is still this one has not been read for it, and a failed read keeps it.
       */
      const before = tip.get()
      const kept = before.status === "ready" ? before.value : undefined
      /** What this subscription last showed, so a read of the same time shows the same object. */
      let time: ChainTime | undefined
      const show = () => {
        const s = tip.get()
        // A failed read again withholds the tip, as a failed first read does.
        if (s.status !== "ready" || s.value === kept || s.error !== undefined) return set(undefined)
        const { seconds } = s.value
        // A new time after one this subscription already showed is a block seen landing.
        if (seconds !== time?.seconds)
          time = { seconds, lead: time ? seconds - now() / 1000 : undefined }
        set(time)
      }
      const off = tip.subscribe(show)
      show()
      return () => {
        off()
        set(undefined)
      }
    },
  })
}
