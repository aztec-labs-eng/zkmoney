import { useSession } from "../../session/session"
import {
  freshAddressAvailable,
  swapEscrowAvailable,
  swapManifestRead,
} from "./freshAddressAvailability"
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
