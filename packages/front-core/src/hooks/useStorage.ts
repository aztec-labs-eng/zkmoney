import { useEffect, useState } from "react"
import {
  AccountStorage,
  AddressBookStorage,
  BalanceStorage,
  TokenPriceStorage,
  ContactStorage,
  LinkedWalletStorage,
  NetworkStorage,
  TokenStorage,
  type IStorageAdapter,
  type NetworkStorageConfig,
} from "src/core"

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
      TokenStorage.get(_storageAdapter)
      ContactStorage.get(_storageAdapter)
      AddressBookStorage.get(_storageAdapter)
      LinkedWalletStorage.get(_storageAdapter)
      TokenPriceStorage.get(_storageAdapter)
      setStorageAdapter(_storageAdapter)
    }
    initStorage()
  }, [storageAdapter])

  return { storageAdapter }
}
