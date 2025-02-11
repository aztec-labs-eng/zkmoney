import React, { createContext, useContext, useState, useEffect } from "react"
import { assert } from "ts-essentials"

//i have this as a context, could use a tool such as useGlobalState to make this cleaner to manage.

interface AdvancedSettingsContextType {
  showGetInfo: boolean
  setShowGetInfo: (show: boolean) => void
}

const AdvancedSettingsContext = createContext<AdvancedSettingsContextType | undefined>(undefined)

export function AdvancedSettingsProvider({ children }: { children: React.ReactNode }) {
  // Initialize state from localStorage, defaulting to false if not found

  const [showGetInfo, setShowGetInfo] = useState(() => {
    const saved = localStorage.getItem("showGetInfo")
    return saved ? JSON.parse(saved) : false
  })

  useEffect(() => {
    localStorage.setItem("showGetInfo", JSON.stringify(showGetInfo))
  }, [showGetInfo])

  return (
    <AdvancedSettingsContext.Provider value={{ showGetInfo, setShowGetInfo }}>
      {children}
    </AdvancedSettingsContext.Provider>
  )
}

export function useAdvancedSettingsContext() {
  const context = useContext(AdvancedSettingsContext)
  assert(context, "useAdvancedSettingsContext must be used within a AdvancedSettingsProvider")
  return context
}
