/**
 * The web wallet's one pending-deposit processing observer: each funded, unswept deposit is read against its own
 * portal through the shared capacity registry, and the activity feed, the notifications and the deposit sheets all
 * take its reason from here.
 */
import { useEffect, useState } from "react"
import type { Address } from "viem"
import { readSipaPortalTerms } from "@obsidion/sdk"
import {
  ActivityFeed,
  createSipaProcessingObserver,
  isStuckSweep,
  sipaReasonShown,
  SIPADepositStore,
  STUCK_SWEEP_MS,
  type SipaProcessingObserver,
  type SipaProcessingState,
} from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { isDemoMode } from "../../dev/demoFlag"
import { l1PublicClient } from "../../config/oxideTuple"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { getWithdrawalStore } from "../withdraw/withdrawGateway"
import { depositCapacityStore } from "./capacityStore"

let observer: SipaProcessingObserver | undefined
let attached = false

/**
 * Undefined until the config profile has booted, and in demo mode: neither has an L1 chain to read. A capture that
 * shows reasons replaces this module.
 */
export function sipaProcessingObserver(): SipaProcessingObserver | undefined {
  if (observer) return observer
  if (import.meta.env.DEV && isDemoMode()) return undefined
  let config: ReturnType<typeof getConfig>
  try {
    config = getConfig()
  } catch {
    return undefined
  }
  let client: ReturnType<typeof l1PublicClient> | undefined
  observer = createSipaProcessingObserver({
    deposits: SIPADepositStore.get(webStorage),
    capacity: depositCapacityStore,
    readTerms: async (implementation: Address) =>
      readSipaPortalTerms((client ??= l1PublicClient(config)), implementation),
    l1ChainId: config.l1ChainId,
  })
  return observer
}

/** The page's one activity feed, with pending deposits annotated by the observer. */
export function bridgeActivityFeed(): ActivityFeed {
  const feed = ActivityFeed.get(SIPADepositStore.get(webStorage), getWithdrawalStore())
  const source = sipaProcessingObserver()
  if (source && !attached) {
    attached = true
    feed.setProcessingSource(source)
  }
  return feed
}

/**
 * One deposit's live processing state. `state` gates the manual sweep; `shown` is what a sheet states, by the shared
 * `sipaReasonShown` rule, and turns on by itself when the deposit reaches the stuck clock.
 */
export function useSipaProcessing(sipaAddress: string | undefined): {
  state?: SipaProcessingState
  shown?: SipaProcessingState
} {
  const source = sipaProcessingObserver()
  const [state, setState] = useState(() =>
    sipaAddress ? source?.stateFor(sipaAddress) : undefined,
  )
  const [, tick] = useState(0)
  useEffect(() => {
    if (!source || !sipaAddress) {
      setState(undefined)
      return
    }
    const update = () => setState(source.stateFor(sipaAddress))
    const stop = source.subscribe(update)
    update()
    return stop
  }, [source, sipaAddress])
  const record = sipaAddress ? SIPADepositStore.get(webStorage).get(sipaAddress as Address) : null
  const now = Date.now()
  const stuckAt =
    state && record && !isStuckSweep(record, now) ? record.startTime + STUCK_SWEEP_MS : undefined
  useEffect(() => {
    if (stuckAt === undefined) return
    const timer = setTimeout(() => tick((n) => n + 1), Math.max(0, stuckAt - Date.now()))
    return () => clearTimeout(timer)
  }, [stuckAt])
  // With no rail record the deposit is not on the stuck clock: only a blocker is stated.
  const shown = sipaReasonShown(state, record ?? { phase: "funded", startTime: now }, now)
  return { state, shown: shown ? state : undefined }
}
