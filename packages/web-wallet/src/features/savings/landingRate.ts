/** The rate the landing advertises, read with no account. */
import { holdingYields } from "@obsidion/front-core/holdings"
import { useSyncExternalStore } from "react"
import { erc20Abi } from "viem"
import type { Address } from "viem"
import { getConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"
import { createExternalState } from "../../lib/externalState"
import { withTimeout } from "../../lib/withTimeout"

/** The best rate among the profile's open yield holdings that name a source. */
async function readLandingRate(): Promise<number | undefined> {
  const config = getConfig()
  const l1 = l1PublicClient(config)
  const yields = holdingYields(l1, { l1ChainId: config.l1ChainId })
  const rates = await Promise.all(
    config.holdings.map(async (listing) => {
      if (listing.kind !== "yield" || !listing.yield || listing.exitOnly) return undefined
      const source = listing.yield
      const address = listing.held as Address
      const decimals = await l1.readContract({ address, abi: erc20Abi, functionName: "decimals" })
      return yields(source, address, 10n ** BigInt(decimals))
    }),
  )
  const known = rates.filter((rate): rate is number => rate !== undefined)
  return known.length ? Math.max(...known) : undefined
}

/** How long the landing waits on the live rate before it shows without one. */
const LIVE_APY_WAIT_MS = 2_000

type LiveApy = { settled: false } | { settled: true; apy: number | undefined }
const liveApy = createExternalState<LiveApy>({ settled: false })
let liveApyStarted = false

/** Read once per page, as soon as the config is up, so the landing usually has it by the PXE. */
export function prefetchLiveSavingsApy(): void {
  if (liveApyStarted) return
  liveApyStarted = true
  withTimeout(readLandingRate(), LIVE_APY_WAIT_MS).then(
    (apy) => liveApy.set({ settled: true, apy }),
    () => liveApy.set({ settled: true, apy: undefined }),
  )
}

export function useLiveSavingsApy(): LiveApy {
  prefetchLiveSavingsApy()
  return useSyncExternalStore(liveApy.subscribe, liveApy.get)
}
