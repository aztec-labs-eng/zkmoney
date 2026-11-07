/**
 * The web wallet's pending-deposit processing observer: each funded, unswept deposit is read against its own portal
 * through the shared capacity registry. The UI capture replaces this module to drive capacity states without a chain.
 */
import type { Address } from "viem"
import { readSipaPortalTerms } from "@obsidion/sdk"
import {
  createSipaProcessingObserver,
  type ReadonlyStore,
  readyValue,
  type RecordSet,
  type SipaDeposit,
  type SipaProcessingObserver,
} from "@obsidion/front-core"
import { isDemoMode } from "../../dev/demoFlag"
import { l1PublicClient, requireTupleField } from "../../config/oxideTuple"
import type { Session } from "../../session/session"
import { depositCapacityStore } from "./capacityStore"

/** Undefined in demo mode, which has no L1 chain to read. */
export function sipaProcessingObserver(
  page: Pick<Session["page"], "config" | "chain" | "capacity">,
  deposits: ReadonlyStore<RecordSet<SipaDeposit>>,
): SipaProcessingObserver | undefined {
  if (import.meta.env.DEV && isDemoMode()) return undefined
  const { config, chain } = page
  let client: ReturnType<typeof l1PublicClient> | undefined
  return createSipaProcessingObserver({
    deposits,
    capacity: (key) => depositCapacityStore(page, key),
    readTerms: async (route) =>
      readSipaPortalTerms((client ??= l1PublicClient(config)), {
        ...route,
        // eslint-disable-next-line local/legacy-read -- ZKM-1914
        token: requireTupleField(await readyValue(chain.oxideTuple), "token") as Address,
      }),
    l1ChainId: config.l1ChainId,
  })
}
