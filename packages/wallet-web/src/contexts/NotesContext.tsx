import React, { createContext, useContext, useState, useEffect } from "react"

//i have this as a context, could use a tool such as useGlobalState to make this cleaner to manage.

interface NotesContextType {
  showNotes: boolean
  setShowNotes: (show: boolean) => void
}

const NotesContext = createContext<NotesContextType | undefined>(undefined)

export function NotesProvider({ children }: { children: React.ReactNode }) {
  // Initialize state from localStorage, defaulting to false if not found
  const [showNotes, setShowNotes] = useState(() => {
    const saved = localStorage.getItem("showNotes")
    return saved ? JSON.parse(saved) : false
  })

  // Update localStorage whenever showNotes changes
  useEffect(() => {
    localStorage.setItem("showNotes", JSON.stringify(showNotes))
  }, [showNotes])

  return (
    <NotesContext.Provider value={{ showNotes, setShowNotes }}>
      {children}
    </NotesContext.Provider>
  )
}

export function useNotesContext() {
  const context = useContext(NotesContext)
  if (context === undefined) {
    throw new Error("useNotesContext must be used within a NotesProvider")
  }
  return context
} 