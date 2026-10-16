import { useEffect, useState } from "react"
import { RequestStorage, type PaymentRequest } from "@obsidion/front-core"

const RETRY_MS = 5_000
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
  const [all, setAll] = useState<PaymentRequest[] | null>(null)
  const [requestsFailed, setRequestsFailed] = useState(false)
  const [clock, setClock] = useState(0)

  useEffect(() => {
    let active = true
    let reads = 0
    const store = RequestStorage.get()
    let retry: ReturnType<typeof setTimeout> | undefined
    const load = () => {
      clearTimeout(retry)
      const read = ++reads
      const current = () => active && read === reads
      store.list().then(
        (rows) => {
          if (!current()) return
          setAll(rows)
          setRequestsFailed(false)
        },
        () => {
          if (!current()) return
          setRequestsFailed(true)
          retry = setTimeout(load, RETRY_MS)
        },
      )
    }
    load()
    const unsubscribe = store.subscribe(load)
    return () => {
      active = false
      clearTimeout(retry)
      unsubscribe()
    }
  }, [])

  useEffect(() => {
    const now = Date.now()
    const next = nextExpiry(all ?? [], now)
    if (next === undefined) return
    const timer = setTimeout(() => setClock((c) => c + 1), Math.min(next - now + 1, MAX_TIMEOUT_MS))
    return () => clearTimeout(timer)
  }, [all, clock])

  return { records: all, unavailable: requestsFailed, clock }
}
