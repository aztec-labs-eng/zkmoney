import React, { createContext, useContext, useState, useEffect } from "react"

//i have this as a context, could use a tool such as useGlobalState to make this cleaner to manage.

interface AdvancedSettingsContextType {
  showNotes: boolean
  setShowNotes: (show: boolean) => void
  showGetInfo: boolean
  setShowGetInfo: (show: boolean) => void
}

const AdvancedSettingsContext = createContext<AdvancedSettingsContextType | undefined>(undefined)

export function AdvancedSettingsProvider({ children }: { children: React.ReactNode }) {
  // Initialize state from localStorage, defaulting to false if not found
  const [showNotes, setShowNotes] = useState(() => {
    const saved = localStorage.getItem("showNotes")
    return saved ? JSON.parse(saved) : false
  })

  const [showGetInfo, setShowGetInfo] = useState(() => {
    const saved = localStorage.getItem("showGetInfo")
    return saved ? JSON.parse(saved) : false
  })

  // Update localStorage whenever showNotes changes
  useEffect(() => {
    localStorage.setItem("showNotes", JSON.stringify(showNotes))
  }, [showNotes])

  useEffect(() => {
    localStorage.setItem("showGetInfo", JSON.stringify(showGetInfo))
  }, [showGetInfo])

  return (
    <AdvancedSettingsContext.Provider value={{ showNotes, setShowNotes, showGetInfo, setShowGetInfo }}>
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