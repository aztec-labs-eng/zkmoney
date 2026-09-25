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
  SIPADepositStore,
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

/** The live processing state of one deposit; undefined while it is not waiting for a sweep. */
export function useSipaProcessing(
  sipaAddress: string | undefined,
): SipaProcessingState | undefined {
  const source = sipaProcessingObserver()
  const [state, setState] = useState(() =>
    sipaAddress ? source?.stateFor(sipaAddress) : undefined,
  )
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
  return state
}
