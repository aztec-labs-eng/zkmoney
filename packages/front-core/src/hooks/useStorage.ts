import { useEffect, useState } from "react"
import { AccountStorage, BalanceStorage, TokenPriceStorage } from "src/backend"
import {
  AddressBookStorage,
  EmailStorage,
  IStorageAdapter,
  NetworkStorage,
  NetworkStorageConfig,
  TokenStorage,
} from "@obsidion/sdk"

export const useStorage = (
  networkConfig: NetworkStorageConfig,
  _storageAdapter: IStorageAdapter,
) => {
  const [storageAdapter, setStorageAdapter] = useState<IStorageAdapter | null>(null)
  useEffect(() => {
    const initStorage = async () => {
      console.log("initStorage...")
      console.log("env", networkConfig.env)
      if (storageAdapter || !networkConfig.env) return

      NetworkStorage.get(_storageAdapter, networkConfig)
      AccountStorage.get(_storageAdapter)
      BalanceStorage.get(_storageAdapter)
      EmailStorage.get(_storageAdapter)
      TokenStorage.get(_storageAdapter)
      AddressBookStorage.get(_storageAdapter)
      TokenPriceStorage.get(_storageAdapter)
      setStorageAdapter(_storageAdapter)
    }
    initStorage()
  }, [storageAdapter])

  return { storageAdapter }
}
