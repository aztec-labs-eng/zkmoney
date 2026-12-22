import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { WalletError } from "../errors"
import type { QueryEntry, QueryFactory } from "../runtime/query"
import type { Service } from "../runtime/service"
import { liveStore } from "../store/liveStore"
import type { ReadonlyStore } from "../store/store"

export const CHAIN_POLL_MS = 5000

export interface ChainTime {
  seconds: number
  lead: number | undefined
}

export type ChainClock = ReadonlyStore<ChainTime | undefined>

export const chainSeconds = (time: ChainTime | undefined) => time?.seconds

export const chainLead = (time: ChainTime | undefined) => time?.lead

interface Tip {
  block: number
  seconds: number
}

export function chainClock(
  query: QueryFactory,
  wallet: Service<{ node: AztecNode }>,
  now: () => number,
): ChainClock {
  return subscribedTime(nodeTip(query, wallet), now)
}

function nodeTip(query: QueryFactory, wallet: Service<{ node: AztecNode }>): QueryEntry<Tip> {
  const needs = { wallet }
  const tip: QueryEntry<Tip> = query<[], Tip, typeof needs>("chainClock", {
    needs,
    async load(_signal, { wallet: { node } }) {
      const block = Number(await node.getBlockNumber())
      const held = tip.get()
      if (held.status === "ready" && held.value.block === block) return { ...held.value }
      const header = (await node.getBlockData("latest"))?.header
      if (!header) throw new WalletError("unknown", "no L2 block")
      return {
        block: Number(header.globalVariables.blockNumber),
        seconds: Number(header.globalVariables.timestamp),
      }
    },
    poll: CHAIN_POLL_MS,
  })()
  return tip
}

function subscribedTime(tip: QueryEntry<Tip>, now: () => number): ChainClock {
  return liveStore<ChainTime | undefined>(undefined, {
    whileSubscribed(set) {
      tip.refresh()
      const before = tip.get()
      const kept = before.status === "ready" ? before.value : undefined
      let time: ChainTime | undefined
      const show = () => {
        const s = tip.get()
        if (s.status !== "ready" || s.value === kept || s.error !== undefined) return set(undefined)
        const { seconds } = s.value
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
