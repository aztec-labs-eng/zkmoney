import { AztecAddress, AztecNode, Fr, PXE } from "@aztec/aztec.js"
import { ADDRESS_BOOK_STORAGE_KEY, SECRET_KEY_STORAGE_KEY } from "src/backend/services"
import { CompleteAddress, computePartialAddress } from "@aztec/stdlib/contract"
import { compAddrToAztecAddrStr } from "src/utils"
import { AddressEntry, SignKeyConfig } from "src/types"
import { DripperContractArtifact } from "@defi-wonderland/aztec-standards/current/artifacts/artifacts/Dripper"
import {
  AccountStorage,
  BalanceStorage,
  ConnectionStorage,
  EmailStorage,
  LAST_JWK_ID_UPDATE_CHECK_KEY,
  NetworkConfig,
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

// sync only contract addresses except
// account: can be imported and fully recovred manually with passkey
// balances: can be fetched
// contacts: can be imported manually
// transactions: can be fetched
// export const registerContractFromObsidionPXE = async (
//   pxe: PXE,
//   node: AztecNode,
//   network: NetworkConfig,
// ) => {
//   try {
//     const addresses = await AddressStorage.getCurrentNetworkAddresses()
//     console.log("addresses: ", addresses)

//     if (!addresses) {
//       console.log("No addresses found for network:" + network.name)
//       return
//     }

//     // Process contract registrations concurrently
//     await Promise.all([
//       // Obsidion deployer fpc
//       (async () => {
//         if (addresses.obsidionDeployerFPC) {
//           const obsidionDeployerFPCContractInstanceExists = (
//             await pxe.getContractMetadata(AztecAddress.fromString(addresses.obsidionDeployerFPC))
//           ).contractInstance

//           let instance = null
//           if (obsidionDeployerFPCContractInstanceExists) {
//             console.log(
//               "Obsidion Deployer FPC contract already registered for network:" + network.name,
//             )
//             return
//           } else {
//             instance = await node.getContract(
//               AztecAddress.fromString(addresses.obsidionDeployerFPC),
//             )
//             if (!instance) {
//               console.log("No obsidion deployer fpc contract found for network:" + network.name)
//               return
//             }
//             await pxe.registerContract({
//               instance,
//               artifact: ObsidionDeployerFPCContractArtifact,
//             })
//           }

//           console.log("fetchedContract Obsidion Deployer FPC", instance)

//           if (!instance) {
//             console.log("No obsidion deployer fpc contract found for network:" + network.name)
//             return
//           }

//           await pxe.registerAccount(
//             Fr.fromString(OBSIDION_DEPLOYER_SECRET_KEY),
//             await computePartialAddress(instance),
//           )
//         }
//       })(),

//       // // FPC
//       // (async () => {
//       //   console.log("importing fpc")
//       //   if (addressesFrom.fpcAddress) {
//       //     const fpcContractInstanceExists = (
//       //       await pxe.getContractMetadata(AztecAddress.fromString(addressesFrom.fpcAddress))
//       //     ).contractInstance

//       //     if (fpcContractInstanceExists) {
//       //       console.log("FPC contract already registered for network:" + network.name)
//       //       return
//       //     }

//       //     const fpcContractMetadata = await pxe.getContractMetadata(
//       //       AztecAddress.fromString(addressesFrom.fpcAddress),
//       //     )

//       //     if (!fpcContractMetadata.contractInstance) {
//       //       console.log("No fpc contract found for network:" + network.name)
//       //       return
//       //     }

//       //     const fetchedContract = await node.getContract(
//       //       AztecAddress.fromString(addressesFrom.fpcAddress),
//       //     )

//       //     if (!fetchedContract) {
//       //       console.log("No fpc contract found for network:" + network.name)
//       //       return
//       //     }

//       //     await pxe.registerContract({
//       //       instance: fetchedContract,
//       //       artifact: ObsidionDeployerFPCContractArtifact,
//       //     })
//       //   }
//       // })(),

//       // Webauthn module
//       (async () => {
//         if (addresses.webauthnModule) {
//           const webauthnModuleContractInstanceExists = (
//             await pxe.getContractMetadata(AztecAddress.fromString(addresses.webauthnModule))
//           ).contractInstance

//           if (webauthnModuleContractInstanceExists) {
//             console.log("Webauthn module contract already registered for network:" + network.name)
//             return
//           }

//           const fetchedContract = await node.getContract(
//             AztecAddress.fromString(addresses.webauthnModule),
//           )

//           if (!fetchedContract) {
//             console.log("No webauthn module contract found for network:" + network.name)
//             return
//           }

//           await pxe.registerContract({
//             instance: fetchedContract,
//             artifact: WebauthnModuleContractArtifact,
//           })
//         }
//       })(),

//       //dripper
//       (async () => {
//         if (addresses.dripper) {
//           const dripperContractInstanceExists = (
//             await pxe.getContractMetadata(AztecAddress.fromString(addresses.dripper))
//           ).contractInstance

//           if (dripperContractInstanceExists) {
//             console.log("Dripper contract already registered for network:" + network.name)
//             return
//           }

//           const fetchedContract = await node.getContract(AztecAddress.fromString(addresses.dripper))

//           if (!fetchedContract) {
//             console.log("No dripper contract found for network:" + network.name)
//             return
//           }

//           await pxe.registerContract({
//             instance: fetchedContract,
//             artifact: DripperContractArtifact,
//           })
//         }
//       })(),

//       // Dev module
//       (async () => {
//         if (addresses.devModule) {
//           const devModuleContractInstanceExists = (
//             await pxe.getContractMetadata(AztecAddress.fromString(addresses.devModule))
//           ).contractInstance

//           if (devModuleContractInstanceExists) {
//             console.log("Dev module contract already registered for network:" + network.name)
//             return
//           }

//           const fetchedContract = await node.getContract(
//             AztecAddress.fromString(addresses.devModule),
//           )

//           if (!fetchedContract) {
//             console.log("No dev module contract found for network:" + network.name)
//             return
//           }

//           await pxe.registerContract({
//             instance: fetchedContract,
//             artifact: DevModuleContractArtifact,
//           })
//         }
//       })(),

//       // Identity registry
//       (async () => {
//         if (addresses.identityRegistry) {
//           const identityRegistryContractInstanceExists = (
//             await pxe.getContractMetadata(AztecAddress.fromString(addresses.identityRegistry))
//           ).contractInstance

//           if (identityRegistryContractInstanceExists) {
//             console.log("Identity registry contract already registered for network:" + network.name)
//             return
//           }

//           const fetchedContract = await node.getContract(
//             AztecAddress.fromString(addresses.identityRegistry),
//           )

//           if (!fetchedContract) {
//             console.log("No identity registry contract found for network:" + network.name)
//             return
//           }

//           await pxe.registerContract({
//             instance: fetchedContract,
//             artifact: IdentityRegistryContractArtifact,
//           })
//         }
//       })(),

//       // Email registry
//       (async () => {
//         if (addresses.emailRegistry) {
//           const emailRegistryContractInstanceExists = (
//             await pxe.getContractMetadata(AztecAddress.fromString(addresses.emailRegistry))
//           ).contractInstance

//           if (emailRegistryContractInstanceExists) {
//             console.log("Email registry contract already registered for network:" + network.name)
//             return
//           }

//           const fetchedContract = await node.getContract(
//             AztecAddress.fromString(addresses.emailRegistry),
//           )

//           if (!fetchedContract) {
//             console.log("No email registry contract found for network:" + network.name)
//             return
//           }

//           await pxe.registerContract({
//             instance: fetchedContract,
//             artifact: EmailRegistryContractArtifact,
//           })
//         }
//       })(),

//       // Tokens (already using Promise.all internally)
//       (async () => {
//         if (addresses.tokens) {
//           // const TokenContractArtifact = (await import("@aztec/noir-contracts.js/Token"))
//           //   .TokenContractArtifact
//           const TokenContractArtifact = (
//             await import("@defi-wonderland/aztec-standards/current/artifacts/artifacts/Token.js")
//           ).TokenContractArtifact
//           await Promise.all(
//             Object.entries(addresses.tokens).map(async ([symbol, address]) => {
//               // temp fix: skip tokens other than holonym
//               if (symbol !== "USDC") {
//                 return
//               }
//               const tokenContractInstanceExists = (
//                 await pxe.getContractMetadata(AztecAddress.fromString(address))
//               ).contractInstance

//               if (tokenContractInstanceExists) {
//                 console.log(
//                   `Token contract already registered for ${symbol} on network: ${network.name}`,
//                 )
//                 return
//               }

//               console.log("registering token", symbol, address)

//               const fetchedContract = await node.getContract(AztecAddress.fromString(address))
//               console.log("fetchedContract", fetchedContract)
//               console.log("fetchedContract", fetchedContract?.currentContractClassId.toString())

//               if (!fetchedContract) {
//                 console.log(`No token contract found for ${symbol} on network: ${network.name}`)
//                 return
//               }

//               await pxe.registerContract({
//                 instance: fetchedContract,
//                 artifact: TokenContractArtifact,
//               })
//             }),
//           )
//         }
//       })(),
//     ])
//     ;(async () => {
//       const accounts = AccountStorage.getAccounts()
//       await Promise.all(
//         accounts.map(async (account) => {
//           const addr = await compAddrToAztecAddrStr(account.completeAddress)
//           const fetchedContract = await node.getContract(AztecAddress.fromString(addr))
//           if (!fetchedContract) {
//             console.log(
//               `No contract found for ${account.completeAddress} on network: ${network.name}`,
//             )
//             return
//           }

//           await pxe.registerContract({
//             instance: fetchedContract,
//             artifact: ObsidionAccountContractArtifact,
//           })

//           const completeAddress = await CompleteAddress.fromString(account.completeAddress)

//           const registeredAccounts = await pxe.getRegisteredAccounts()
//           console.log("registeredAccounts", registeredAccounts)
//           if (registeredAccounts.includes(completeAddress)) {
//             console.log("Account already registered for network:" + network.name)
//             return
//           }
//           const signKeyType = account.signKeyConfig?.type
//           let secretKey: string | null = null
//           if (signKeyType === SIGN_KEY_TYPE.WEB_AUTHN) {
//             const credId = account.signKeyConfig?.webauthnData?.credentialId
//             console.log("credId", credId)
//             secretKey = getSecretKeyFromLocalStorage(credId)
//           } else if (signKeyType === SIGN_KEY_TYPE.DEV) {
//             secretKey = account.signKeyConfig?.devKey
//           }

//           if (secretKey) {
//             console.log("registering account. secretKey", secretKey)
//             await pxe.registerAccount(Fr.fromString(secretKey), completeAddress.partialAddress)
//           } else {
//             console.log("No secret key found for account:", account.completeAddress)
//           }
//         }),
//       )
//     })()

//     // register senders
//     ;(async () => {
//       const senders = localStorage.getItem(ADDRESS_BOOK_STORAGE_KEY)

//       if (senders) {
//         const parsedSenders = JSON.parse(senders)
//         const network = NetworkStorage.getNetworkSync().name
//         const senderAddresses = parsedSenders[network]

//         // Fix: Check if senderAddresses exists and is an array or object
//         if (senderAddresses && typeof senderAddresses === "object") {
//           // Loop through each address key and its entries
//           for (const [addressKey, entries] of Object.entries(senderAddresses)) {
//             // Each key maps to an array of AddressEntry objects
//             const addressEntries = entries as AddressEntry[]
//             // Register each entry's address from the AddressEntry object
//             for (const entry of addressEntries) {
//               await pxe.registerSender(AztecAddress.fromString(entry.address))
//             }
//           }
//         }
//       }
//     })()
//   } catch (error) {
//     console.error("Error registering contracts in registerContractFromObsidionPXE:", error)
//   }
// }
