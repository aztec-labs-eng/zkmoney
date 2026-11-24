import { useStore } from "@obsidion/front-core/react"
import { savedEtherfiAddress } from "@obsidion/front-core"
import type { Address } from "viem"
import { contactBook } from "../../session/contacts"
import { useSession } from "../../session/session"
import { etherfiAvailable, swapManifestRead } from "./freshAddressAvailability"
import { useOxideTuple } from "./useOxideTuple"

/** `etherfiAvailable` on this page's manifest; `false` while not `enabled`, which reads nothing. */
export function useEtherfiAvailable(enabled = true): boolean | undefined {
  const { config } = useSession().page
  const tuple = useOxideTuple(enabled && swapManifestRead(config))
  return enabled ? etherfiAvailable(config, tuple) : false
}

/** The most recently used saved ether.fi Cash address, `null` when none is kept; `undefined` while reading. */
export function useSavedEtherfiAddress(): Address | null | undefined {
  return useStore(contactBook(useSession()), savedEtherfiAddress)
}
