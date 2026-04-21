import { useEffect, useState } from "react"
import {
  AccountStorage,
  AddressBookStorage,
  BalanceStorage,
  EmailStorage,
  IdentityStorage,
  LastJwkIdUpdateStorage,
  NetworkStorage,
  NetworkStorageConfig,
  TokenStorage,
  UserPreferencesStorage,
  SelectedAssetStorage,
  TxServiceStorage,
  UIConfigStorage,
  IStorageAdapter,
  SecretKeyStorage,
  TokenPriceStorage,
} from "src/backend"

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

      UIConfigStorage.get(_storageAdapter)
      NetworkStorage.get(_storageAdapter, networkConfig)
      AccountStorage.get(_storageAdapter)
      BalanceStorage.get(_storageAdapter)
      EmailStorage.get(_storageAdapter)
      TokenStorage.get(_storageAdapter)
      AddressBookStorage.get(_storageAdapter)
      IdentityStorage.get(_storageAdapter)
      UserPreferencesStorage.get(_storageAdapter)
      LastJwkIdUpdateStorage.get(_storageAdapter)
      TxServiceStorage.get(_storageAdapter)
      SelectedAssetStorage.get(_storageAdapter)
      SecretKeyStorage.get(_storageAdapter)
      TokenPriceStorage.get(_storageAdapter)
      setStorageAdapter(_storageAdapter)
    }
    initStorage()
  }, [storageAdapter])

  return { storageAdapter }
}
