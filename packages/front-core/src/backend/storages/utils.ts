import { StorageManager } from "./StorageManager"
import { SECRET_KEY_STORAGE_KEY } from "./authenticators/WebAuthnAuthenticatorServiceStorage"
import { compAddrToAztecAddrStr } from "src/utils"
import { AccountState } from "src/types"
import { BrowserStorageAdapter } from "./interfaces"

// TODO: don't directly rm local storage but use storage classes
export const resetStorageForNetwork = async (
  networkName: string,
  networkType: string = "testnet",
) => {
  const adapter = new BrowserStorageAdapter()

  // Initialize storage manager
  const storageManager = StorageManager.initialize(adapter, networkType)

  const network = storageManager.network.getNetworkSync()
  // set isInitialized to false
  network.isInitialized = false
  await storageManager.network.updateNetwork(network.name, network)

  // Get accounts before clearing to handle balance and WebAuthn data
  const accounts = storageManager.account.getAccounts()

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
      await storageManager.balance.removeAllBalances(account.completeAddress)

      // Clear EmailStorage data for accounts
      await storageManager.email.removeEmailFromRegistry(
        await compAddrToAztecAddrStr(account.completeAddress),
      )

      // Clear IdentityStorage data for accounts
      await storageManager.identity.clearIdentityCache(
        await compAddrToAztecAddrStr(account.completeAddress),
      )
    }),
  )

  // Clear all accounts for the current network
  storageManager.account.clearAllAccountsForCurrentNetwork(networkName)

  // Clear all tokens for the current network
  storageManager.token.clearTokensForCurrentNetwork()

  // Clear all balances
  storageManager.balance.clear()

  // Clear all connections
  storageManager.connection.cleanupAllConnections()

  // Clear all email data
  storageManager.email.clear()

  // Clear all identity data
  storageManager.identity.clear()

  // Clear all user preferences
  storageManager.preferences.clear()

  // Clear all last JWK ID update checks
  storageManager.lastJwkIdUpdate.clear()

  console.log(`Storage cleared for network: ${networkName}`)
}
