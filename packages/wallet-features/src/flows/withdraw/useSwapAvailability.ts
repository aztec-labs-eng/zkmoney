import {
  freshAddressAvailable,
  ethPayoutAvailable,
  swapManifestRead,
  UNREAD,
  type Page,
  type Session,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { PageReads } from "../pageChain"
import { useOxideTuple } from "./useOxideTuple"

/** What the hooks read of the front's page: its config and its manifest tuple. */
type ManifestSession = Pick<Session, "page"> & { page: Pick<Page, "config" | "chain"> }

/**
 * `ethPayoutAvailable` for a burn from `source`, null while it is unread, or from the pinned
 * deployment when absent. Read only where the answer waits on it.
 */
export function useEthPayoutAvailable(
  session: ManifestSession & { page: Pick<PageReads, "ethPayout"> },
  source?: OxideEnvTuple | null,
): boolean | undefined {
  const { config, ethPayout } = session.page
  const waits = swapManifestRead(config)
  const pinned = useOxideTuple(session, waits && source === undefined)
  const tuple = source === undefined ? pinned : source
  const served = useStore(waits && tuple ? ethPayout(tuple) : UNREAD)
  return ethPayoutAvailable(config, served)
}

/** `freshAddressAvailable` on this page's manifest, read unless the showcase flag answers. */
export function useFreshAddressAvailable(session: ManifestSession): boolean | undefined {
  const { config } = session.page
  return freshAddressAvailable(config, useOxideTuple(session, !config.swapRouteShowcase))
}
