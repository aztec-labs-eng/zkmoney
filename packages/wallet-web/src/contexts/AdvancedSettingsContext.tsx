import React, { createContext, useContext, useState, useEffect } from "react"

//i have this as a context, could use a tool such as useGlobalState to make this cleaner to manage.

interface AdvancedSettingsContextType {
  showNotes: boolean
  setShowNotes: (show: boolean) => void
  showPXEInfo: boolean
  setShowPXEInfo: (show: boolean) => void
}

const AdvancedSettingsContext = createContext<AdvancedSettingsContextType | undefined>(undefined)

export function AdvancedSettingsProvider({ children }: { children: React.ReactNode }) {
  // Initialize state from localStorage, defaulting to false if not found
  const [showNotes, setShowNotes] = useState(() => {
    const saved = localStorage.getItem("showNotes")
    return saved ? JSON.parse(saved) : false
  })

  const [showPXEInfo, setShowPXEInfo] = useState(() => {
    const saved = localStorage.getItem("showPXEInfo")
    return saved ? JSON.parse(saved) : false
  })

  // Update localStorage whenever showNotes changes
  useEffect(() => {
    localStorage.setItem("showNotes", JSON.stringify(showNotes))
  }, [showNotes])

  useEffect(() => {
    localStorage.setItem("showPXEInfo", JSON.stringify(showPXEInfo))
  }, [showPXEInfo])

  return (
    <AdvancedSettingsContext.Provider value={{ showNotes, setShowNotes, showPXEInfo, setShowPXEInfo }}>
      {children}
    </AdvancedSettingsContext.Provider>
  )
}

export function useAdvancedSettingsContext() {
  const context = useContext(AdvancedSettingsContext)
  if (context === undefined) {
    throw new Error("useAdvancedSettingsContext must be used within a AdvancedSettingsProvider")
  }
  return context
} 