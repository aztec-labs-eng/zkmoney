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
  WebStorageAdapter,
  SelectedAssetStorage,
  TxServiceStorage,
  UIConfigStorage,
  IStorageAdapter,
  SecretKeyStorage,
  TokenPriceStorage,
} from "src/backend"

export const useStorage = (env: string) => {
  const [storageAdapter, setStorageAdapter] = useState<IStorageAdapter | null>(null)
  useEffect(() => {
    const initStorage = async () => {
      if (storageAdapter || !env) return

      // make this conditional on env, e.g. mobile -> MobileStorageAdapter, web -> WebStorageAdapter
      const webStorage = new WebStorageAdapter()
      UIConfigStorage.get(webStorage)
      NetworkStorage.get(webStorage, env)
      AccountStorage.get(webStorage)
      BalanceStorage.get(webStorage)
      EmailStorage.get(webStorage)
      TokenStorage.get(webStorage)
      AddressBookStorage.get(webStorage)
      ConnectionStorage.get(webStorage)
      IdentityStorage.get(webStorage)
      UserPreferencesStorage.get(webStorage)
      LastJwkIdUpdateStorage.get(webStorage)
      TxServiceStorage.get(webStorage)
      SelectedAssetStorage.get(webStorage)
      SecretKeyStorage.get(webStorage)
      TokenPriceStorage.get(webStorage)
      setStorageAdapter(webStorage)
    }
    initStorage()
  }, [storageAdapter])

  return { storageAdapter }
}
