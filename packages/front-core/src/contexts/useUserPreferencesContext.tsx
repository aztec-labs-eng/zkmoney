import { assert } from "ts-essentials"
import { createContext, useContext, ReactNode, useEffect, useState } from "react"
import { UserPreferencesStorage } from "src/backend"

interface UserPreferencesContextProps {
  autoAddEmailRecipients: boolean
  toggleAutoAddEmailRecipients: () => void
}

const UserPreferencesContext = createContext<UserPreferencesContextProps | undefined>(undefined)

export const UserPreferencesProvider = ({ children }: { children: ReactNode }) => {
  const [autoAddEmailRecipients, setAutoAddEmailRecipients] = useState(false)

  useEffect(() => {
    const loadAutoAddEmailRecipients = async () => {
      const val = await UserPreferencesStorage.get().getAutoAddEmailRecipients()
      setAutoAddEmailRecipients(val)
    }
    loadAutoAddEmailRecipients()
  }, [])

  const toggleAutoAddEmailRecipients = async () => {
    const newVal = !autoAddEmailRecipients
    await UserPreferencesStorage.get().setAutoAddEmailRecipients(newVal)
    setAutoAddEmailRecipients(newVal)
  }

  // Save to storage whenever the value changes
  useEffect(() => {
    const saveAutoAddEmailRecipients = async () => {
      const val = await UserPreferencesStorage.get().getAutoAddEmailRecipients()
      if (val !== autoAddEmailRecipients) {
        await UserPreferencesStorage.get().setAutoAddEmailRecipients(autoAddEmailRecipients)
      }
    }
    saveAutoAddEmailRecipients()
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
