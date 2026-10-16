import { useEffect, useMemo, useState } from "react"
import { RequestStorage, usePaymentRequestRecords, type PaymentRequest } from "@obsidion/front-core"

const MAX_TIMEOUT_MS = 2_147_483_647

/** The earliest expiry not yet passed among pending requests. */
function nextExpiry(requests: readonly PaymentRequest[], now: number): number | undefined {
  let next: number | undefined
  for (const r of requests) {
    if (r.status !== "pending" || r.expiresAt == null || r.expiresAt < now) continue
    if (next === undefined || r.expiresAt < next) next = r.expiresAt
  }
  return next
}

/** Live request records with retry and expiry-driven refreshes. */
export function useRequestRecords() {
  const { records: all, unavailable } = usePaymentRequestRecords(
    useMemo(() => RequestStorage.get(), []),
  )
  const [clock, setClock] = useState(0)

  useEffect(() => {
    const now = Date.now()
    const next = nextExpiry(all ?? [], now)
    if (next === undefined) return
    const timer = setTimeout(() => setClock((c) => c + 1), Math.min(next - now + 1, MAX_TIMEOUT_MS))
    return () => clearTimeout(timer)
  }, [all, clock])

  return { records: all, unavailable, clock }
}
