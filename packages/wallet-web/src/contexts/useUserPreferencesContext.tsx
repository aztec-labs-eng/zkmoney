import assert from "assert"
import { createContext, useContext, ReactNode, useEffect, useState } from "react"
import { UserPreferencesStorage } from "src/backend/storages/UserPreferencesStorage"

interface UserPreferencesContextProps {
  autoAddEmailRecipients: boolean
  toggleAutoAddEmailRecipients: () => void
}

const UserPreferencesContext = createContext<UserPreferencesContextProps | undefined>(undefined)

export const UserPreferencesProvider = ({ children }: { children: ReactNode }) => {
  const [autoAddEmailRecipients, setAutoAddEmailRecipients] = useState(() => {
    return UserPreferencesStorage.getAutoAddEmailRecipients()
  })

  const toggleAutoAddEmailRecipients = () => {
    setAutoAddEmailRecipients((prev) => !prev)
  }

  // Save to storage whenever the value changes
  useEffect(() => {
    UserPreferencesStorage.setAutoAddEmailRecipients(autoAddEmailRecipients)
  }, [autoAddEmailRecipients])

  return (
    <UserPreferencesContext.Provider
      value={{
        autoAddEmailRecipients,
        toggleAutoAddEmailRecipients,
      }}
    >
      {children}
    </UserPreferencesContext.Provider>
  )
}

export const useUserPreferencesContext = () => {
  const context = useContext(UserPreferencesContext)
  assert(context, "useUserPreferencesContext must be used within a UserPreferencesProvider")
  return context
}
