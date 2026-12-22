import { useState } from "react"
import {
  chainSeconds,
  memoryStore,
  type ChainClock,
  type ChainTime,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"

type ChainClockPage = { chainClock: ChainClock }

const unwatched = () => memoryStore<ChainTime | undefined>(undefined).readonly

export function usePolledChainSeconds(
  session: { page: ChainClockPage },
  on = true,
): number | undefined {
  const [idle] = useState(unwatched)
  return useStore(on ? session.page.chainClock : idle, chainSeconds)
}
