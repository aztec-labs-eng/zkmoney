import { useEffect, useState } from "react"
import {
  AccountStorage,
  AddressBookStorage,
  BalanceStorage,
  ConnectionStorage,
  EmailStorage,
  IdentityStorage,
  LastJwkIdUpdateStorage,
  NetworkStorage,
  TokenStorage,
  UserPreferencesStorage,
  SelectedAssetStorage,
  TxServiceStorage,
  UIConfigStorage,
  IStorageAdapter,
  SecretKeyStorage,
  TokenPriceStorage,
} from "src/backend"

export const useStorage = (env: string, _storageAdapter: IStorageAdapter) => {
  const [storageAdapter, setStorageAdapter] = useState<IStorageAdapter | null>(null)
  useEffect(() => {
    const initStorage = async () => {
      if (storageAdapter || !env) return

      // make this conditional on env, e.g. mobile -> MobileStorageAdapter, web -> WebStorageAdapter
      UIConfigStorage.get(_storageAdapter)
      NetworkStorage.get(_storageAdapter, env)
      AccountStorage.get(_storageAdapter)
      BalanceStorage.get(_storageAdapter)
      EmailStorage.get(_storageAdapter)
      TokenStorage.get(_storageAdapter)
      AddressBookStorage.get(_storageAdapter)
      ConnectionStorage.get(_storageAdapter)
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
