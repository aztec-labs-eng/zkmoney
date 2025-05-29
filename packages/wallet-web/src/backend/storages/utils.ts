import { AztecAddress, AztecNode, Fr, PXE, AccountManager, GrumpkinScalar } from "@aztec/aztec.js"
import { NetworkConfig, NetworkStorage, NETWORK } from "./NetworkStorage"
import {
  TOKENS_LOCAL_STORAGE_KEY,
  ADDRESS_BOOK_STORAGE_KEY,
  AccountStorage,
  BalanceStorage,
  LAST_JWK_ID_UPDATE_CHECK_KEY,
  EmailStorage,
} from "src/backend"
import {
  OBSIDION_DEPLOYER_SECRET_KEY,
  ContractService,
  ObsidionDeployerFPCContractClass,
  AUTH_TYPE,
} from "@obsidion/kernel"
// Import ContractService directly from the artifact directory to ensure we get the latest version
import { CompleteAddress, computePartialAddress } from "@aztec/stdlib/contract"
import { compAddrToAztecAddrStr } from "src/utils"
import { AccountState, AddressEntry } from "src/types"
import { SECRET_KEY_STORAGE_KEY } from "../services/storages/WebAuthnAuthenticatorServiceStorage"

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
}

// Function to register just the obsidion deployer account
async function registerObsidionDeployerOnly(
  pxe: PXE,
  node: AztecNode,
  obsidionDeployerAddress: string,
): Promise<boolean> {
  try {
    console.log("Focusing on obsidion deployer registration for testnet")

    // Convert address string to AztecAddress
    const address = AztecAddress.fromString(obsidionDeployerAddress)
    console.log(`Using obsidionDeployerFPC at ${address.toString()}`)

    // Get the contract instance
    const instance = await node.getContract(address)
    if (!instance) {
      console.error(`Contract instance not found for obsidionDeployerFPC at ${address.toString()}`)
      return false
    }

    // Try different approaches to register the obsidion deployer account

    // Method 1: Try direct account registration
    try {
      console.log(`Registering obsidion deployer account with secret key`)
      const partialAddress = await computePartialAddress(instance)
      await pxe.registerAccount(Fr.fromString(OBSIDION_DEPLOYER_SECRET_KEY), partialAddress)
      console.log("Successfully registered obsidion deployer account via direct registration")
      return true
    } catch (error) {
      console.warn("Direct account registration failed, trying AccountManager approach:", error)
    }

    // Method 2: Try with AccountManager
    try {
      console.log("Trying with AccountManager")
      const wallet = await (
        await AccountManager.create(
          pxe,
          Fr.fromString(OBSIDION_DEPLOYER_SECRET_KEY),
          await ObsidionDeployerFPCContractClass.create(
            GrumpkinScalar.fromString(OBSIDION_DEPLOYER_SECRET_KEY),
            node,
          ),
          instance.salt,
        )
      ).getWallet()

      console.log("Successfully created obsidion deployer wallet via AccountManager")
      return true
    } catch (error) {
      console.error("AccountManager approach failed:", error)
      return false
    }
  } catch (error) {
    console.error("Error registering obsidion deployer:", error)
    return false
  }
}

// // Register contracts and accounts for any network type
// export const registerContractFromObsidionPXE = async (
//   pxe: PXE,
//   node: AztecNode,
//   network: NetworkConfig,
// ) => {
//   try {
//     // Get addresses from AddressStorage
//     const addresses = await AddressStorage.getCurrentNetworkAddresses()
//     console.log("Addresses from AddressStorage:", addresses)

//     if (!addresses) {
//       console.log("No addresses found for network:" + network.name)
//       return
//     }

//     // Initialize ContractService with the appropriate network type
//     const networkType = network.type === NETWORK.TESTNET ? "testnet" : "sandbox"
//     console.log(`Using ContractService for ${networkType} registration`)
//     console.log(`Network node URL for ${network.name}: ${network.nodeUrl}`)

//     // Get the singleton instance of ContractService
//     // const contractService = ContractService.getInstance(node, pxe, networkType)

//     // Save addresses to ContractService
//     try {
//       // await contractService.saveContractAddresses(addresses)
//       console.log("Successfully saved addresses to ContractService")
//     } catch (error) {
//       console.error(`Error saving contract addresses:`, error)
//       // Continue with registration using the addresses we have
//     }

//     // For testnet, focus on obsidion deployer which is critical
//     if (networkType === "testnet" && addresses.obsidionDeployerFPC) {
//       try {
//         console.log(
//           `For testnet, focusing on obsidion deployer registration using node URL: ${network.nodeUrl}`,
//         )
//         // Use our local function that directly registers the obsidion deployer
//         const success = await registerObsidionDeployerOnly(pxe, node, addresses.obsidionDeployerFPC)
//         if (success) {
//           console.log("Successfully registered obsidion deployer account for testnet")
//         } else {
//           console.error("Failed to register obsidion deployer for testnet")
//         }
//       } catch (error) {
//         console.error("Error registering obsidion deployer:", error)
//       }
//     } else {
//       // For other networks, do full contract registration
//       try {
//         console.log(
//           `Performing full contract registration for ${networkType} using node URL: ${network.nodeUrl}`,
//         )
//         // await contractService.registerContracts()
//         console.log("Successfully completed full contract registration")
//       } catch (error) {
//         console.error("Error during contract registration:", error)
//       }
//     }

//     // Register user accounts
//     await registerUserAccounts(pxe, node, network)

//     // Register senders
//     await registerSenders(pxe)
//   } catch (error) {
//     console.error("Error in registerContractFromObsidionPXE:", error)
//   }
// }

// Helper function to register user accounts
// async function registerUserAccounts(pxe: PXE, node: AztecNode, network: NetworkConfig) {
//   const accounts = AccountStorage.getAccounts()

//   await Promise.all(
//     accounts.map(async (account) => {
//       try {
//         const address = AztecAddress.fromString(
//           await compAddrToAztecAddrStr(account.completeAddress),
//         )

//         // Check if the account contract exists
//         const fetchedContract = await node.getContract(address)
//         if (!fetchedContract) {
//           console.log(
//             `No contract found for ${account.completeAddress} on network: ${network.name}`,
//           )
//           return
//         }

//         // Check if account is already registered
//         try {
//           const registeredAccounts = await pxe.getRegisteredAccounts()
//           const completeAddress = await CompleteAddress.fromString(account.completeAddress)

//           if (registeredAccounts.includes(completeAddress)) {
//             console.log("Account already registered for network:" + network.name)
//             return
//           }
//         } catch (e) {
//           // Continue with registration
//         }

//         // Get secret key based on sign key type
//         let secretKey: string | null = null
//         const signKeyType = account.signKeyConfig?.type

//         if (signKeyType === AUTH_TYPE.WEB_AUTHN) {
//           const credId = account.signKeyConfig?.webauthnData?.credentialId
//           // secretKey = getSecretKeyFromLocalStorage(credId)
//         } else if (signKeyType === AUTH_TYPE.DEV) {
//           secretKey = account.signKeyConfig?.devKey
//         }

//         if (secretKey) {
//           // Register the user account directly with PXE
//           try {
//             // Register the contract first
//             await pxe.registerContract({
//               instance: fetchedContract,
//               artifact: KernelAccountContractArtifact,
//             })

//             // Then register the account
//             const completeAddress = await CompleteAddress.fromString(account.completeAddress)
//             await pxe.registerAccount(Fr.fromString(secretKey), completeAddress.partialAddress)

//             console.log(`Successfully registered account ${account.completeAddress}`)
//           } catch (err) {
//             console.error(`Error registering account contract:`, err)
//           }
//         } else {
//           console.log("No secret key found for account:", account.completeAddress)
//         }
//       } catch (err) {
//         console.error("Error registering user account:", err)
//       }
//     }),
//   )
// }

// Helper function to register senders
async function registerSenders(pxe: PXE) {
  try {
    const senders = localStorage.getItem(ADDRESS_BOOK_STORAGE_KEY)

    if (senders) {
      const parsedSenders = JSON.parse(senders)
      const network = NetworkStorage.getNetworkSync().name
      const senderAddresses = parsedSenders[network]

      // Check if senderAddresses exists and is an object
      if (senderAddresses && typeof senderAddresses === "object") {
        // Loop through each address key and its entries
        for (const [addressKey, entries] of Object.entries(senderAddresses)) {
          // Each key maps to an array of AddressEntry objects
          const addressEntries = entries as AddressEntry[]
          // Register each entry's address from the AddressEntry object
          for (const entry of addressEntries) {
            try {
              await pxe.registerSender(AztecAddress.fromString(entry.address))
            } catch (err) {
              console.warn(`Error registering sender ${entry.address}:`, err)
            }
          }
        }
      }
    }
  } catch (err) {
    console.error("Error registering senders:", err)
  }
}
