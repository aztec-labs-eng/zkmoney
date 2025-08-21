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
} from "src/backend"

export const useStorage = (env: string) => {
  const [storageInitialized, setStorageInitialized] = useState(false)
  useEffect(() => {
    const initStorage = async () => {
      if (storageInitialized || !env) return
      const webStorage = new WebStorageAdapter()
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
      setStorageInitialized(true)
    }
    initStorage()
  }, [storageInitialized])

  return { storageInitialized }
}
