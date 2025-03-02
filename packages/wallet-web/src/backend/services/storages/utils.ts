import { AccountManager, AztecAddress, createPXEClient, Fq, Fr } from "@aztec/aztec.js"
import { NetworkConfig } from "./NetworkStorage"
import {
  ADDRESS_STORAGE_KEY,
  TOKENS_LOCAL_STORAGE_KEY,
  ADDRESS_BOOK_STORAGE_KEY,
  AccountStorage,
  BalanceStorage,
  AddressStorage,
} from "src/backend/services"
import { SECRET_KEY_STORAGE_KEY } from "src/hooks/useWebAuthn"
import { SchnorrAccountContract } from "@aztec/accounts/schnorr"
import { ObsidionSponsorContractArtifact, WebauthnModuleContractArtifact } from "@obsidion/kernel"

export const resetStorageForNetwork = async (networkName: string) => {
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
    }),
  )

  // Clear all accounts for the current network
  AccountStorage.clearAllAccountsForCurrentNetwork(networkName)

  // Clear AddressStorage for current network
  const addressData = localStorage.getItem(ADDRESS_STORAGE_KEY)
  if (addressData) {
    const parsedData = JSON.parse(addressData)
    delete parsedData[networkName]
    localStorage.setItem(ADDRESS_STORAGE_KEY, JSON.stringify(parsedData))
  }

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
}

// sync only contract addresses except
// account: can be imported and fully recovred manually with passkey
// balances: can be fetched
// contacts: can be imported manually
// transactions: can be fetched
export const synchNetwork = async (networkFrom: NetworkConfig, networkTo: NetworkConfig) => {
  console.log("synchNetwork", networkFrom, networkTo)
  /*
  - instantiate 2 pxes
  - contracts: get all contracts from networkFrom and register them in networkTo
  */
  if (networkFrom.type !== networkTo.type) {
    console.log("Network types do not match")
    return
  }

  if (networkFrom.id !== networkTo.id) {
    console.log("Network ids do not match")
    return
  }

  console.log("instantiating pxes")

  const pxeFrom = createPXEClient(networkFrom.pxeUrl)
  const pxeTo = createPXEClient(networkTo.pxeUrl)

  console.log("getting addresses")
  const addressesFrom = await AddressStorage.getAddressesByNetwork(networkFrom.name)

  if (!addressesFrom) {
    console.log("No addresses found for network:" + networkFrom.name)
    return
  }

  if (networkTo.type === "devnet" && addressesFrom.obsidionAccount) {
    console.log("registering obsidian account")
    // obsidian account
    const obsidianAccountContractMetadata = await pxeFrom.getContractMetadata(
      AztecAddress.fromString(addressesFrom.obsidionAccount),
    )

    if (!obsidianAccountContractMetadata) {
      console.log("No obsidian account contract found for network:" + networkFrom.name)
      return
    }

    const accountContract = new SchnorrAccountContract(
      Fq.fromString(addressesFrom.obsidionAccountSigningKey),
    )
    const accountTo = await AccountManager.create(
      pxeTo,
      new Fr(0),
      accountContract,
      obsidianAccountContractMetadata.contractInstance?.salt,
    )
    await accountTo.register()
  }

  // fpc
  console.log("importing fpc")
  if (addressesFrom.fpcAddress) {
    const fpcContractMetadata = await pxeFrom.getContractMetadata(
      AztecAddress.fromString(addressesFrom.fpcAddress),
    )

    if (!fpcContractMetadata) {
      console.log("No fpc contract found for network:" + networkFrom.name)
      return
    }

    await pxeTo.registerContract({
      instance: fpcContractMetadata.contractInstance!,
      artifact: ObsidionSponsorContractArtifact,
    })
  }

  if (addressesFrom.webauthnModule) {
    // webauthn module
    const webauthnModuleContractMetadata = await pxeFrom.getContractMetadata(
      AztecAddress.fromString(addressesFrom.webauthnModule),
    )

    if (!webauthnModuleContractMetadata) {
      console.log("No webauthn module contract found for network:" + networkFrom.name)
      return
    }

    await pxeTo.registerContract({
      instance: webauthnModuleContractMetadata.contractInstance!,
      artifact: WebauthnModuleContractArtifact,
    })
  }
  // tokens

  // local storage

  await AddressStorage.setAddressesByNetwork(networkTo.name, addressesFrom)
}
