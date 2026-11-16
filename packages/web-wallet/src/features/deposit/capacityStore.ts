/**
 * The page's portal capacity stores. Every screen that shows or checks deposit capacity (connected
 * funding, addresses, pending deposits) takes its store from here, so each bucket has one poll and one observation.
 * The UI capture server replaces this module to drive capacity states without a chain.
 */
import {
  activeCapacityKey as fundingCapacityKey,
  type PortalCapacityKey,
  type PortalCapacityStore,
} from "@obsidion/front-core"
import type { PageFacts } from "../../session/pageChain"
import type { Session } from "../../session/session"

/**
 * The shared store for one capacity bucket. Pass the portal a deposit was made to (it may differ from the active
 * deployment), or `await activeCapacityKey()` for new funding. Throws on a malformed key.
 */
export function depositCapacityStore(
  { capacity }: Pick<Session["page"], "capacity">,
  key: PortalCapacityKey,
): PortalCapacityStore {
  return capacity.store(key)
}

/** {@link fundingCapacityKey} for the page. */
export const activeCapacityKey = (page: PageFacts, rowToken?: string): Promise<PortalCapacityKey> =>
  fundingCapacityKey(page, rowToken)
