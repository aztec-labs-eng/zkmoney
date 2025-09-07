import { useEffect, useState } from "react"
import {
  AccountStorage,
  AddressBookStorage,
  BalanceStorage,
  ConnectionStorage,
  EmailStorage,
  IdentityStorage,
  NetworkStorage,
  TokenStorage,
  UserPreferencesStorage,
  SelectedAssetStorage,
  TxServiceStorage,
  UIConfigStorage,
  SecretKeyStorage,
  TokenPriceStorage,
  IStorageAdapter,
} from "@obsidion/front-core"
import { AsyncStorageAdapter } from "../adapters/AsyncStorageAdapter"

export const useStorageNative = (env: string) => {
  const [storageAdapter, setStorageAdapter] = useState<IStorageAdapter | null>(null)

  useEffect(() => {
    const initStorage = async () => {
      if (storageAdapter || !env) return

      // Use AsyncStorage adapter for React Native
      const asyncStorage = new AsyncStorageAdapter()

      // Initialize all storage instances with the AsyncStorage adapter
      UIConfigStorage.get(asyncStorage)
      NetworkStorage.get(asyncStorage, env)
      AccountStorage.get(asyncStorage)
      BalanceStorage.get(asyncStorage)
      EmailStorage.get(asyncStorage)
      TokenStorage.get(asyncStorage)
      AddressBookStorage.get(asyncStorage)
      ConnectionStorage.get(asyncStorage)
      IdentityStorage.get(asyncStorage)
      UserPreferencesStorage.get(asyncStorage)
      TxServiceStorage.get(asyncStorage)
      SelectedAssetStorage.get(asyncStorage)
      SecretKeyStorage.get(asyncStorage)
      TokenPriceStorage.get(asyncStorage)

      setStorageAdapter(asyncStorage)
    }

    initStorage()
  }, [storageAdapter, env])

  return { storageAdapter }
}
