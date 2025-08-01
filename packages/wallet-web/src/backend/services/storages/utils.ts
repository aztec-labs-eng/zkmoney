import { ADDRESS_BOOK_STORAGE_KEY, SECRET_KEY_STORAGE_KEY } from "src/backend/services"
import { compAddrToAztecAddrStr } from "src/utils"
import {
  AccountStorage,
  BalanceStorage,
  ConnectionStorage,
  EmailStorage,
  LAST_JWK_ID_UPDATE_CHECK_KEY,
  NetworkStorage,
  TOKENS_LOCAL_STORAGE_KEY,
} from "src/backend/storages"

export const resetStorageForNetwork = async (networkName: string) => {
  const network = NetworkStorage.getNetworkSync()
  // set isInitialized to false
  network.isInitialized = false
  await NetworkStorage.updateNetwork(network.name, network)

  // Get accounts before clearing to handle balance and WebAuthn data
  const accounts = AccountStorage.getAccounts()

  // Process accounts asynchronously to collect credential IDs and clear balances
  await Promise.all(
    accounts.map(async (account) => {
      // Check if account has WebAuthn credential ID
      const credentialId = account.signKeyConfig?.webauthnData?.credentialId
      if (credentialId) {
        const secretKeysData = localStorage.getItem(SECRET_KEY_STORAGE_KEY)
        if (secretKeysData) {
          const secretKeys = JSON.parse(secretKeysData)
          delete secretKeys[credentialId]
          localStorage.setItem(SECRET_KEY_STORAGE_KEY, JSON.stringify(secretKeys))
        }
      }

      // Remove balance for each account being deleted
      await BalanceStorage.removeAllBalances(account.completeAddress)

      // Clear EmailStorage data for accounts
      await EmailStorage.removeEmailFromRegistry(
        await compAddrToAztecAddrStr(account.completeAddress),
      )
    }),
  )

  // Clear all accounts for the current network
  AccountStorage.clearAllAccountsForCurrentNetwork(networkName)

  // Clear TokenService data for current network
  const tokenData = localStorage.getItem(TOKENS_LOCAL_STORAGE_KEY)
  if (tokenData) {
    const parsedData = JSON.parse(tokenData)
    delete parsedData[networkName]
    localStorage.setItem(TOKENS_LOCAL_STORAGE_KEY, JSON.stringify(parsedData))
  }

  // Clear AddressBookService data for current network
  const addressBookData = localStorage.getItem(ADDRESS_BOOK_STORAGE_KEY)
  if (addressBookData) {
    const parsedData = JSON.parse(addressBookData)
    delete parsedData[networkName]
    localStorage.setItem(ADDRESS_BOOK_STORAGE_KEY, JSON.stringify(parsedData))
  }

  // Clear LastJwkIdUpdateStorage data for current network
  const lastJwkIdUpdateCheck = localStorage.getItem(LAST_JWK_ID_UPDATE_CHECK_KEY)
  if (lastJwkIdUpdateCheck) {
    const parsedData = JSON.parse(lastJwkIdUpdateCheck)
    let network = NetworkStorage.getNetworkSync()

    if (network.id) {
      delete parsedData[network.id]
    } else {
      const networkId = await NetworkStorage.getNetworkId(network.nodeUrl)
      if (networkId) {
        delete parsedData[networkId]
      }
    }

    localStorage.setItem(LAST_JWK_ID_UPDATE_CHECK_KEY, JSON.stringify(parsedData))
  }

  // Clear ConnectionStorage data for current network
  ConnectionStorage.cleanupAllConnections()
}
