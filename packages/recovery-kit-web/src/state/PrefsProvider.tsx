import React, { createContext, useCallback, useContext, useMemo, useState } from "react"

const STORAGE_KEY = "rk.expertMode"

interface Prefs {
  /** Reveals raw addresses, hashes and calldata across every screen. */
  expertMode: boolean
  toggleExpertMode: () => void
}

const PrefsContext = createContext<Prefs | null>(null)

export function PrefsProvider({ children }: { children: React.ReactNode }) {
  const [expertMode, setExpertMode] = useState(() => localStorage.getItem(STORAGE_KEY) === "1")

  const toggleExpertMode = useCallback(() => {
    setExpertMode((prev) => {
      localStorage.setItem(STORAGE_KEY, prev ? "0" : "1")
      return !prev
    })
  }, [])

  const value = useMemo(() => ({ expertMode, toggleExpertMode }), [expertMode, toggleExpertMode])
  return <PrefsContext.Provider value={value}>{children}</PrefsContext.Provider>
}

export function usePrefs(): Prefs {
  const prefs = useContext(PrefsContext)
  if (!prefs) throw new Error("usePrefs called outside PrefsProvider")
  return prefs
}
