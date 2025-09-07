import { createContext, useContext, ReactNode } from "react"
import { useStorage } from "../hooks"
import { assert } from "ts-essentials"

type StorageContextProps = ReturnType<typeof useStorage>

const StorageContext = createContext<StorageContextProps | undefined>(undefined)

export const StorageProvider = ({ children, env }: { children: ReactNode; env: string }) => {
  const storage = useStorage(env)

  return <StorageContext.Provider value={storage}>{children}</StorageContext.Provider>
}

export const useStorageContext = (): StorageContextProps => {
  const context = useContext(StorageContext)
  assert(context, "useStorageContext must be used within a StorageProvider")
  return context
}
