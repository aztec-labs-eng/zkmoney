import { useEffect, useState } from "react"
import {
  RecurringRequestStorage,
  RequestStorage,
  type PaymentRequest,
  type RecurringRequest,
} from "@obsidion/front-core"
import { periodLabel } from "./recurringView"

/** Every stored series and every period row, kept current with both stores. */
export function useRecurringRequests(): {
  series: RecurringRequest[]
  periods: PaymentRequest[]
  loaded: boolean
} {
  const [state, setState] = useState<{
    series: RecurringRequest[]
    periods: PaymentRequest[]
    loaded: boolean
  }>({ series: [], periods: [], loaded: false })
  useEffect(() => {
    let live = true
    const load = () =>
      void Promise.all([RecurringRequestStorage.get().list(), RequestStorage.get().list()])
        .then(([series, rows]) => {
          if (live) setState({ series, periods: rows.filter((r) => r.seriesId), loaded: true })
        })
        .catch((err) => console.warn("[recurringRequests] read failed:", err))
    load()
    const offSeries = RecurringRequestStorage.get().subscribe(load)
    const offRows = RequestStorage.get().subscribe(load)
    return () => {
      live = false
      offSeries()
      offRows()
    }
  }, [])
  return state
}

/** "Monthly · payment 3 of 12" when `row` is one period of a stored series. */
export function usePeriodLabel(
  row: Pick<PaymentRequest, "seriesId" | "periodIndex"> | undefined,
): string | undefined {
  const [series, setSeries] = useState<RecurringRequest | null>(null)
  const seriesId = row?.seriesId
  useEffect(() => {
    if (!seriesId) return
    let live = true
    void RecurringRequestStorage.get()
      .findById(seriesId)
      .then((s) => live && setSeries(s))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [seriesId])
  return row && series ? periodLabel(row, series) : undefined
}
