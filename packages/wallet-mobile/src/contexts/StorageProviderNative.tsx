import { createContext, useContext, ReactNode } from "react"
import { useStorageNative } from "../hooks/useStorageNative"

type StorageContextProps = ReturnType<typeof useStorageNative>

const StorageContext = createContext<StorageContextProps | undefined>(undefined)

export const StorageProviderNative = ({ children, env }: { children: ReactNode; env: string }) => {
  const storage = useStorageNative(env)

  return <StorageContext.Provider value={storage}>{children}</StorageContext.Provider>
}

export const useStorageContextNative = (): StorageContextProps => {
  const context = useContext(StorageContext)
  if (!context) {
    throw new Error("useStorageContextNative must be used within a StorageProviderNative")
  }
  return context
}
