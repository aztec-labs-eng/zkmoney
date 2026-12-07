import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react"
import { useDomEffect, useDomLayoutEffect } from "../useDomEffect"

/**
 * What asks for the user's attention on the page, so one thing asks at a time. The keep-open notice
 * shows over any open sheet, since no sheet says it; the bell's toasts wait until every sheet has
 * closed and the notice has gone.
 */
export interface Attention {
  /** Whether a sheet is open. */
  sheetOpen: boolean
  /** How many sheets are open, so what shows over them can rise above a new one. */
  sheets: number
  /** Whether the keep-open notice shows. */
  noticeShown: boolean
}

interface AttentionReports {
  /** A sheet opened; the returned call says it closed. */
  openSheet: () => () => void
  showNotice: (shown: boolean) => void
}

const QUIET: Attention = { sheetOpen: false, sheets: 0, noticeShown: false }
const AttentionContext = createContext<Attention>(QUIET)
const ReportsContext = createContext<AttentionReports | null>(null)

/** Follows the sheets and the keep-open notice under it. */
export function AttentionProvider({ children }: { children: ReactNode }) {
  const [sheets, setSheets] = useState(0)
  const [noticeShown, showNotice] = useState(false)
  const openSheet = useCallback(() => {
    setSheets((open) => open + 1)
    let closed = false
    return () => {
      if (closed) return
      closed = true
      setSheets((open) => open - 1)
    }
  }, [])
  const reports = useMemo(() => ({ openSheet, showNotice }), [openSheet])
  const attention = useMemo(
    () => ({ sheetOpen: sheets > 0, sheets, noticeShown }),
    [sheets, noticeShown],
  )
  return (
    <ReportsContext.Provider value={reports}>
      <AttentionContext.Provider value={attention}>{children}</AttentionContext.Provider>
    </ReportsContext.Provider>
  )
}

/** What asks for attention now. Outside a provider, nothing does. */
export const useAttention = () => useContext(AttentionContext)

/** Counts the calling sheet as open while it is mounted. */
export function useSheetAttention() {
  const openSheet = useContext(ReportsContext)?.openSheet
  useDomLayoutEffect(() => openSheet?.(), [openSheet])
}

/** Reports whether the keep-open notice shows. */
export function useNoticeAttention(shown: boolean) {
  const showNotice = useContext(ReportsContext)?.showNotice
  useDomEffect(() => {
    if (!showNotice || !shown) return
    showNotice(true)
    return () => showNotice(false)
  }, [showNotice, shown])
}
