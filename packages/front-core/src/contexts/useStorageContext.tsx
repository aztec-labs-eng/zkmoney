import { createContext, useContext, ReactNode } from "react"
import { useStorage } from "../hooks"
import { assert } from "ts-essentials"
import { IStorageAdapter } from "src/backend"

type StorageContextProps = ReturnType<typeof useStorage>

const StorageContext = createContext<StorageContextProps | undefined>(undefined)

export const StorageProvider = ({
  children,
  env,
  storageAdapter,
}: {
  children: ReactNode
  env: string
  storageAdapter: IStorageAdapter
}) => {
  const storage = useStorage(env, storageAdapter)

  return <StorageContext.Provider value={storage}>{children}</StorageContext.Provider>
}

export const useStorageContext = (): StorageContextProps => {
  const context = useContext(StorageContext)
  assert(context, "useStorageContext must be used within a StorageProvider")
  return context
}
