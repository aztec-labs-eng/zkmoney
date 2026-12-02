/**
 * The capacity of an address the wallet shows, read from the bucket of the portal that address
 * forwards to. The active deployment is used only for an address derived from it in this session; a
 * recorded SIPA is keyed by its own forwarding-table row's portal; anything else is unknown.
 */
import { useCallback, useMemo } from "react"
import {
  depositCapacityStore,
  sipaRecordRoute,
  targetKeyRead,
  targetRecord,
  targetResolution,
  unprovenPortal,
  UNREAD,
  type CapacityTarget,
  type ChainReads,
  type PageChainConfig,
  type PortalCapacityKey,
  type PortalCapacityRegistry,
  type QueryEntry,
  type PortalCapacityState,
  type ReadonlyStore,
  type TargetCapacity,
  type Session,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"

const UNPROVEN = unprovenPortal("The portal this address forwards to can't be confirmed.")

export function useTargetCapacity(
  {
    page,
    sipaDeposits,
  }: Pick<Session, "sipaDeposits"> & {
    page: {
      config: Pick<PageChainConfig, "l1ChainId">
      seconds: ReadonlyStore<number>
      capacity: PortalCapacityRegistry
      chain: Pick<ChainReads, "sipaPortalTerms"> & {
        capacityKey(rowToken?: string): QueryEntry<PortalCapacityKey>
      }
    }
  },
  target: CapacityTarget,
): TargetCapacity {
  const { config, chain } = page
  const { record, recordLoading } = targetRecord(target, useStore(sipaDeposits.view))
  const route = useMemo(() => (record ? sipaRecordRoute(record) : undefined), [record])
  // The active bucket's key, or the recorded row's terms that name it.
  const keyRead = target.kind === "active" ? chain.capacityKey(target.token) : undefined
  const termsRead =
    target.kind !== "active" && route
      ? chain.sipaPortalTerms(route, record?.tokenAddress)
      : undefined
  const read = keyRead ?? termsRead
  const activeKey = useStore(keyRead ?? UNREAD)
  const rowTerms = useStore(termsRead ?? UNREAD)
  const current = targetKeyRead(activeKey, rowTerms, config.l1ChainId)
  const key = current?.key
  const store = useMemo(() => (key ? depositCapacityStore(page, key) : undefined), [key, page])
  useStore(store?.reads ?? UNREAD)
  const state: PortalCapacityState | undefined = useStore(page.seconds, (at) => store?.state(at))
  const retry = useCallback(() => {
    if (store) void store.retry()
    else read?.refresh()
  }, [store, read])

  const { resolution, unknown } = targetResolution(
    { reading: !!read, recordLoading, read: current, named: !!store },
    UNPROVEN,
  )
  return { resolution, key, store, state, record, terms: current?.terms, unknown, retry }
}
