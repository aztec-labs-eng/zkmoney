import {
  freshAddressAvailable,
  swapEscrowAvailable,
  swapManifestRead,
  type Page,
  type Session,
} from "@obsidion/front-core/headless"
import { useOxideTuple } from "./useOxideTuple"

/** What the hooks read of the front's page: its config and its manifest tuple. */
type ManifestSession = Pick<Session, "page"> & { page: Pick<Page, "config" | "chain"> }

/** `swapEscrowAvailable` on this page's manifest, read only where the answer waits on it. */
export function useSwapEscrowAvailable(session: ManifestSession): boolean | undefined {
  const { config } = session.page
  return swapEscrowAvailable(config, useOxideTuple(session, swapManifestRead(config)))
}

/** `freshAddressAvailable` on this page's manifest, read unless the showcase flag answers. */
export function useFreshAddressAvailable(session: ManifestSession): boolean | undefined {
  const { config } = session.page
  return freshAddressAvailable(config, useOxideTuple(session, !config.swapRouteShowcase))
}
