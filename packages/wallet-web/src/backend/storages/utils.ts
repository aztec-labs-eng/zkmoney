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
import { createPXEService } from "@aztec/pxe/client/lazy"

// TODO: don't directly rm local storage but use storage classes
export const resetStorageForNetwork = async (networkName: string) => {
  console.log("resetStorageForNetwork: Starting reset for network", networkName)

  try {
    const network = NetworkStorage.getNetworkSync()
    // set isInitialized to false
    network.isInitialized = false
    await NetworkStorage.updateNetwork(network.name, network)
    console.log("resetStorageForNetwork: Updated network isInitialized to false")

    // Get accounts before clearing to handle balance and WebAuthn data
    const accounts = AccountStorage.getAccounts()
    console.log("resetStorageForNetwork: Found", accounts.length, "accounts to process")

    // Process accounts asynchronously to collect credential IDs and clear balances
    await Promise.all(
      accounts.map(async (account: AccountState) => {
        try {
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
        } catch (error) {
          console.error(
            "resetStorageForNetwork: Error processing account",
            account.completeAddress,
            error,
          )
        }
      }),
    )
    console.log("resetStorageForNetwork: Finished processing accounts")

    // Clear all accounts for the current network
    AccountStorage.clearAllAccountsForCurrentNetwork(networkName)
    console.log("resetStorageForNetwork: Cleared all accounts for network")

    // Clear TokenService data for current network
    TokenStorage.clearTokensForCurrentNetwork()
    console.log("resetStorageForNetwork: Cleared tokens for network")

    // Clear AddressBookService data for current network
    new AddressBookService().removeAllEntries()
    console.log("resetStorageForNetwork: Cleared address book entries")

    // Clear LastJwkIdUpdateStorage data for current network
    LastJwkIdUpdateStorage.clearForCurrentNetwork()
    console.log("resetStorageForNetwork: Cleared LastJwkIdUpdateStorage")

    try {
      const contractService = ContractService.getInstance()
      await contractService.clearCache()
    } catch (error) {
      console.error("resetStorageForNetwork: Error clearing contract service cache", error)

      localStorage.removeItem("obsidion_contracts_artifact_hash")
      localStorage.removeItem("obsidion_contracts_instances")
      localStorage.removeItem("obsidion_contracts_addresses")
      localStorage.removeItem("obsidion_contracts_mysc")
      localStorage.removeItem("obsidion_contracts_version")
    }

    console.log("resetStorageForNetwork: Reset completed successfully")
  } catch (error) {
    console.error("resetStorageForNetwork: Error during reset", error)
    throw error
  }
}
