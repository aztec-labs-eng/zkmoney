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

type ManifestSession = Pick<Session, "page"> & { page: Pick<Page, "config" | "chain"> }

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

export function useFreshAddressAvailable(session: ManifestSession): boolean | undefined {
  const { config } = session.page
  return freshAddressAvailable(config, useOxideTuple(session, !config.swapRouteShowcase))
}
