import { NetworkStorage } from "./NetworkStorage"
import { ContractService } from "@obsidion/sdk"
import {
  AccountStorage,
  BalanceStorage,
  EmailStorage,
  IdentityStorage,
  TokenStorage,
  LastJwkIdUpdateStorage,
  AddressBookStorage,
} from "src/backend"
import { compAddrToAztecAddrStr } from "src/utils"
import { AccountState } from "src/types"
import { SecretKeyStorage } from "./SecretKeyStorage"

// TODO: don't directly rm local storage but use storage classes
export const resetStorageForNetwork = async (networkName: string) => {
  console.log("resetStorageForNetwork: Starting reset for network", networkName)

  try {
    const network = await NetworkStorage.get().getNetworkSync()
    // set isInitialized to false
    network.isInitialized = false
    await NetworkStorage.get().updateNetwork(network.name, network)
    console.log("resetStorageForNetwork: Updated network isInitialized to false")

    // Get accounts before clearing to handle balance and WebAuthn data
    const accounts = await AccountStorage.get().getAccounts()
    console.log("resetStorageForNetwork: Found", accounts.length, "accounts to process")

    // Process accounts asynchronously to collect credential IDs and clear balances
    await Promise.all(
      accounts.map(async (account: AccountState) => {
        try {
          // Check if account has WebAuthn credential ID
          const credentialId = account.signKeyConfig?.webauthnData?.credentialId
          if (credentialId) {
            await SecretKeyStorage.get().setSecretKey(credentialId, "")
          }

          // Remove balance for each account being deleted
          await BalanceStorage.get().removeAllBalances(account.completeAddress)

          // Clear EmailStorage data for accounts
          await EmailStorage.get().removeEmailFromRegistry(
            await compAddrToAztecAddrStr(account.completeAddress),
          )

          // Clear IdentityStorage data for accounts
          await IdentityStorage.get().clearIdentityCache(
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
    await AccountStorage.get().clearAllAccountsForCurrentNetwork(networkName)
    console.log("resetStorageForNetwork: Cleared all accounts for network")

    // Clear TokenService data for current network
    await TokenStorage.get().clearTokensForCurrentNetwork()
    console.log("resetStorageForNetwork: Cleared tokens for network")

    // Clear AddressBookService data for current network
    await AddressBookStorage.get().removeAllEntries()
    console.log("resetStorageForNetwork: Cleared address book entries")

    // Clear LastJwkIdUpdateStorage data for current network
    await LastJwkIdUpdateStorage.get().clearForCurrentNetwork()
    console.log("resetStorageForNetwork: Cleared LastJwkIdUpdateStorage")

    const contractService = ContractService.getInstance()
    try {
      await contractService.clearCache()
    } catch (error) {
      console.error("resetStorageForNetwork: Error clearing contract service cache", error)

      await contractService.forceClearAllCache()
    }

    console.log("resetStorageForNetwork: Reset completed successfully")
  } catch (error) {
    console.error("resetStorageForNetwork: Error during reset", error)
    throw error
  }
}
