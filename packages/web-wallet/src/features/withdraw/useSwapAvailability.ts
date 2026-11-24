import { useSession } from "@obsidion/front-core/react"
import { freshAddressAvailable, swapEscrowAvailable, swapManifestRead } from "@obsidion/front-core"
import { useOxideTuple } from "./useOxideTuple"

/** `swapEscrowAvailable` on this page's manifest, read only where the answer waits on it. */
export function useSwapEscrowAvailable(): boolean | undefined {
  const { config } = useSession().page
  return swapEscrowAvailable(config, useOxideTuple(swapManifestRead(config)))
}

/** `freshAddressAvailable` on this page's manifest, read unless the showcase flag answers. */
export function useFreshAddressAvailable(): boolean | undefined {
  const { config } = useSession().page
  return freshAddressAvailable(config, useOxideTuple(!config.swapRouteShowcase))
}
