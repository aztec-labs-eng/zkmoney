import { useState, useCallback, useEffect } from "react"
import type { PaylinkRecord } from "src/types"

const STORAGE_KEY = "obsidion_paylink_history"

function loadRecords(): PaylinkRecord[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    return JSON.parse(raw) as PaylinkRecord[]
  } catch {
    return []
  }
}

function saveRecords(records: PaylinkRecord[]) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(records))
}

function autoExpire(records: PaylinkRecord[]): PaylinkRecord[] {
  const now = Date.now()
  let changed = false
  const updated = records.map((r) => {
    if (r.status === "pending" && r.expiration && r.expiration < now) {
      changed = true
      return { ...r, status: "expired" as const }
    }
    return r
  })
  if (changed) saveRecords(updated)
  return updated
}

export function usePaylinkHistory() {
  const [records, setRecords] = useState<PaylinkRecord[]>(() => autoExpire(loadRecords()))

  // Sync if another tab writes to localStorage
  useEffect(() => {
    const handler = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) {
        setRecords(autoExpire(loadRecords()))
      }
    }
    window.addEventListener("storage", handler)
    return () => window.removeEventListener("storage", handler)
  }, [])

  const addRecord = useCallback((record: PaylinkRecord) => {
    setRecords((prev) => {
      if (prev.some((r) => r.id === record.id)) return prev
      const next = [record, ...prev]
      saveRecords(next)
      return next
    })
  }, [])

  const updateStatus = useCallback((id: string, status: PaylinkRecord["status"]) => {
    setRecords((prev) => {
      const next = prev.map((r) => (r.id === id ? { ...r, status } : r))
      saveRecords(next)
      return next
    })
  }, [])

  const removeRecord = useCallback((id: string) => {
    setRecords((prev) => {
      const next = prev.filter((r) => r.id !== id)
      saveRecords(next)
      return next
    })
  }, [])

  return { records, addRecord, updateStatus, removeRecord }
}
