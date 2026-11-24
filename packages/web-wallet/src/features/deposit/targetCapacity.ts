/**
 * The capacity of an address the wallet shows, read from the bucket of the portal that address
 * forwards to. The active deployment is used only for an address derived from it in this session; a
 * recorded SIPA is keyed by its own forwarding-table row's portal; anything else is unknown.
 */
import { useCallback, useMemo, useSyncExternalStore } from "react"
import type { SipaPortalTerms } from "@obsidion/sdk"
import {
  depositCapacityStore,
  portalCapacityKey,
  sipaRecordRoute,
  UNREAD,
  type CapacityEligibility,
  type CapacityTarget,
  type PortalCapacityKey,
  type PortalCapacityState,
  type TargetCapacity,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { useSession } from "../../session/session"

const UNPROVEN: CapacityEligibility = {
  kind: "unsupported",
  reason: "portal-mismatch",
  detail: "The portal this address forwards to can't be confirmed.",
}

const noSubscribe = () => () => {}
const noState = () => undefined

export function useTargetCapacity(target: CapacityTarget): TargetCapacity {
  const { page, sipaDeposits } = useSession()
  const { config, chain } = page
  const { records, loaded, failed } = useStore(sipaDeposits.view)
  const sipa = target.kind === "recorded" ? target.sipaAddress.toLowerCase() : undefined
  const record = sipa ? records.find((r) => r.sipaAddress.toLowerCase() === sipa) : undefined
  // Until the stored records load, a missing record is not yet evidence of a missing origin.
  const recordLoading = !!sipa && !record && (!loaded || failed)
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
  const current: { key?: PortalCapacityKey; terms?: SipaPortalTerms; error?: unknown } | undefined =
    activeKey.status === "ready"
      ? { key: activeKey.value }
      : rowTerms.status === "ready"
      ? {
          terms: rowTerms.value,
          key: portalCapacityKey({
            chainId: config.l1ChainId,
            portal: rowTerms.value.portal,
            token: rowTerms.value.token,
          }),
        }
      : activeKey.status === "failed"
      ? { error: activeKey.error }
      : rowTerms.status === "failed"
      ? { error: rowTerms.error }
      : undefined
  const key = current?.key
  const store = useMemo(() => (key ? depositCapacityStore(page, key) : undefined), [key, page])
  const state: PortalCapacityState | undefined = useSyncExternalStore(
    store ? store.subscribe : noSubscribe,
    store ? store.getState : noState,
  )
  const retry = useCallback(() => {
    if (store) void store.retry()
    else read?.refresh()
  }, [store, read])

  const unknown: CapacityEligibility | undefined = !read
    ? recordLoading
      ? { kind: "checking" }
      : UNPROVEN
    : current?.error !== undefined
    ? {
        kind: "unavailable",
        error: current.error instanceof Error ? current.error : new Error(String(current.error)),
      }
    : !store
    ? { kind: "checking" }
    : undefined

  const resolution = !read
    ? recordLoading
      ? "pending"
      : "missing"
    : current?.error !== undefined
    ? "failed"
    : store
    ? "resolved"
    : "pending"
  return { resolution, key, store, state, record, terms: current?.terms, unknown, retry }
}
