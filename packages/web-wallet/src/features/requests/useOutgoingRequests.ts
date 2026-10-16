import { useMemo } from "react"
import { buildRequestRows, SIPADepositStore, useCachedRecords } from "@obsidion/front-core"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { unlistedCodeRequestIds } from "../receive/receiveCode"
import { useRequestRecords } from "./useRequestRecords"

/** Unpaid outgoing requests; funded links and generic receive codes stay outside the debt count. */
export function useOutgoingRequests() {
  const { records, unavailable, clock } = useRequestRecords()
  const { records: deposits, hydrated: depositsHydrated } = useCachedRecords(
    SIPADepositStore.get(webStorage),
  )
  const requests = useMemo(() => {
    if (!records || unavailable || !depositsHydrated) return []
    const unlisted = unlistedCodeRequestIds()
    const outgoing = records.filter(
      (r) => r.direction === "outgoing" && !unlisted.has(r.id.toLowerCase()),
    )
    const unpaidIds = new Set(
      buildRequestRows(outgoing, Date.now(), deposits)
        .filter((row) => row.statusLabel !== "Payment detected")
        .map((row) => row.id),
    )
    return outgoing.filter((r) => unpaidIds.has(r.id)).sort((a, b) => b.createdAt - a.createdAt)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [records, unavailable, deposits, depositsHydrated, clock])
  return {
    requests,
    contactRequests: requests.filter((r) => r.kind !== "link"),
    linkRequests: requests.filter((r) => r.kind === "link"),
    hydrated: records !== null && depositsHydrated,
    unavailable,
  }
}
