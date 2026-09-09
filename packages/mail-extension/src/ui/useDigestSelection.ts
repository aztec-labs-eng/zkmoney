/**
 * Selection and per-item confirmation state for the digest.
 *
 * Two rules live here rather than in the host: deselecting a row drops its confirmation, and
 * confirmations for rows that leave the list are discarded. Both stop a confirmation being carried
 * by a row the user is no longer looking at.
 */
import { useCallback, useMemo, useState } from "react"
import { safeToSelectAll } from "./totals"
import type { InvoiceRow } from "./types"

export type DigestSelection = {
  selectedIds: ReadonlySet<string>
  confirmedIds: ReadonlySet<string>
  toggleSelect: (id: string, selected: boolean) => void
  toggleConfirm: (id: string, confirmed: boolean) => void
  selectAll: (ids: readonly string[]) => void
  clear: () => void
  /** Rows one click may reach: known payee, signature aligned. */
  safeIds: string[]
}

/** Drops ids that are no longer in the list. */
function present(ids: ReadonlySet<string>, live: ReadonlySet<string>): ReadonlySet<string> {
  if (ids.size === 0) return ids
  const kept = new Set([...ids].filter((id) => live.has(id)))
  return kept.size === ids.size ? ids : kept
}

export function useDigestSelection(rows: readonly InvoiceRow[]): DigestSelection {
  const [rawSelected, setSelected] = useState<ReadonlySet<string>>(() => new Set())
  const [rawConfirmed, setConfirmed] = useState<ReadonlySet<string>>(() => new Set())

  // Pruned on read rather than in an effect, so a refreshed mailbox can never leave a confirmation
  // attached to an invoice that is no longer on screen.
  const liveIds = useMemo(() => new Set(rows.map((row) => row.id)), [rows])
  const selectedIds = useMemo(() => present(rawSelected, liveIds), [rawSelected, liveIds])
  const confirmedIds = useMemo(() => present(rawConfirmed, liveIds), [rawConfirmed, liveIds])

  const toggleSelect = useCallback((id: string, selected: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (selected) next.add(id)
      else next.delete(id)
      return next
    })
    if (!selected) {
      setConfirmed((prev) => {
        if (!prev.has(id)) return prev
        const next = new Set(prev)
        next.delete(id)
        return next
      })
    }
  }, [])

  const toggleConfirm = useCallback((id: string, confirmed: boolean) => {
    setConfirmed((prev) => {
      const next = new Set(prev)
      if (confirmed) next.add(id)
      else next.delete(id)
      return next
    })
  }, [])

  const selectAll = useCallback((ids: readonly string[]) => {
    setSelected((prev) => new Set([...prev, ...ids]))
  }, [])

  const clear = useCallback(() => {
    setSelected(new Set())
    setConfirmed(new Set())
  }, [])

  const safeIds = useMemo(() => safeToSelectAll(rows).map((row) => row.id), [rows])

  return { selectedIds, confirmedIds, toggleSelect, toggleConfirm, selectAll, clear, safeIds }
}
