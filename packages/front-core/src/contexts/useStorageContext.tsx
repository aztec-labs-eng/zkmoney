import { createContext, ReactNode, useContext, useState } from "react"
import { BrowserStorageAdapter } from "src/backend/storages/interfaces"
import { StorageManager } from "src/backend/storages"

// contexts/StorageContext.tsx
const StorageContext = createContext<StorageManager | null>(null)

export const StorageProvider = ({ children }: { children: ReactNode }) => {
  // temp hardcode this for now, should be passed as a prop
  const adapter = new BrowserStorageAdapter()
  const networkType = "sandbox"
  const [storageManager] = useState(() => StorageManager.initialize(adapter, networkType))

  return <StorageContext.Provider value={storageManager}>{children}</StorageContext.Provider>
}

export const useStorageContext = () => {
  const context = useContext(StorageContext)
  if (!context) {
    throw new Error("useStorage must be used within StorageProvider")
  }
  return context
}
