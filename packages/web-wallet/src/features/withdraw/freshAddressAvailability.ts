import { useEffect, useState } from "react"
import { Network } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { getConfig } from "../../config/env"
import { getOxideTuple } from "../../config/oxideTuple"

/** Testnet has no swap stack; sandbox and mainnet both deploy one. */
const hasSwapStack = (network: Network) =>
  network === Network.MAINNET || network === Network.SANDBOX

/**
 * Whether this deployment can run a fresh-address withdrawal: both legs ride the swap escrow
 * routes, so the manifest must name the factory and the network must carry a swap stack.
 */
export function freshAddressAvailable(
  tuple: Pick<OxideEnvTuple, "swapEscrowFactory">,
  network: Network,
): boolean {
  return tuple.swapEscrowFactory != null && hasSwapStack(network)
}

/**
 * `undefined` until the manifest tuple answers, then the availability verdict. A tuple that
 * cannot be read fails closed: the method step must not offer a route the relayer cannot run.
 */
export function useFreshAddressAvailable(): boolean | undefined {
  const [available, setAvailable] = useState<boolean | undefined>(() =>
    hasSwapStack(getConfig().network) ? undefined : false,
  )
  useEffect(() => {
    const config = getConfig()
    if (!hasSwapStack(config.network)) return
    let active = true
    void (async () => {
      try {
        const tuple = await getOxideTuple(config)
        if (active) setAvailable(freshAddressAvailable(tuple, config.network))
      } catch {
        if (active) setAvailable(false)
      }
    })()
    return () => {
      active = false
    }
  }, [])
  return available
}
