import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react"
import { useDomEffect, useDomLayoutEffect } from "../useDomEffect"

export interface Attention {
  sheetOpen: boolean
  sheets: number
  noticeShown: boolean
}

interface AttentionReports {
  openSheet: () => () => void
  showNotice: (shown: boolean) => void
}

const QUIET: Attention = { sheetOpen: false, sheets: 0, noticeShown: false }
const AttentionContext = createContext<Attention>(QUIET)
const ReportsContext = createContext<AttentionReports | null>(null)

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

export const useAttention = () => useContext(AttentionContext)

export function useSheetAttention() {
  const openSheet = useContext(ReportsContext)?.openSheet
  useDomLayoutEffect(() => openSheet?.(), [openSheet])
}

export function useNoticeAttention(shown: boolean) {
  const showNotice = useContext(ReportsContext)?.showNotice
  useDomEffect(() => {
    if (!showNotice || !shown) return
    showNotice(true)
    return () => showNotice(false)
  }, [showNotice, shown])
}
