import { NetworkStorage } from "./NetworkStorage"
import {
  AccountStorage,
  BalanceStorage,
  EmailStorage,
  SECRET_KEY_STORAGE_KEY,
  IdentityStorage,
  TokenStorage,
  AddressBookService,
  LastJwkIdUpdateStorage,
  ContractService,
} from "src/backend"
// Import ContractService directly from the artifact directory to ensure we get the latest version
import { compAddrToAztecAddrStr } from "src/utils"
import { AccountState } from "src/types"

// TODO: don't directly rm local storage but use storage classes
export const resetStorageForNetwork = async (networkName: string) => {
  const network = NetworkStorage.getNetworkSync()
  // set isInitialized to false
  network.isInitialized = false
  await NetworkStorage.updateNetwork(network.name, network)

  // Get accounts before clearing to handle balance and WebAuthn data
  const accounts = AccountStorage.getAccounts()

  // Process accounts asynchronously to collect credential IDs and clear balances
  await Promise.all(
    accounts.map(async (account: AccountState) => {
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

      // Clear IdentityStorage data for accounts
      await IdentityStorage.clearIdentityCache(
        await compAddrToAztecAddrStr(account.completeAddress),
      )
    }),
  )

  // Clear all accounts for the current network
  AccountStorage.clearAllAccountsForCurrentNetwork(networkName)

  // Clear TokenService data for current network
  TokenStorage.clearTokensForCurrentNetwork()

  // Clear AddressBookService data for current network
  new AddressBookService().removeAllEntries()

  // Clear LastJwkIdUpdateStorage data for current network
  LastJwkIdUpdateStorage.clearForCurrentNetwork()

  const contractService = ContractService.getInstance()
  await contractService.clearCache()
}
