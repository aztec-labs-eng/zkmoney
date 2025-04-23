import {
  AccountManager,
  AztecAddress,
  AztecNode,
  AztecNode,
  createPXEClient,
  Fq,
  Fr,
  PXE,
  PXE,
} from "@aztec/aztec.js"
import { NETWORK, NetworkConfig, NetworkStorage } from "./NetworkStorage"
import { NETWORK, NetworkConfig, NetworkStorage } from "./NetworkStorage"
import {
  ADDRESS_STORAGE_KEY,
  TOKENS_LOCAL_STORAGE_KEY,
  ADDRESS_BOOK_STORAGE_KEY,
  AccountStorage,
  BalanceStorage,
  AddressStorage,
  LAST_JWK_ID_UPDATE_CHECK_KEY,
  EmailStorage,
  SECRET_KEY_STORAGE_KEY,
} from "src/backend/services"
import {
  ObsidionDeployerFPCContractClass,
  ObsidionDeployerFPCContractArtifact,
  WebauthnModuleContractArtifact,
  DevModuleContractArtifact,
  OBSIDION_DEPLOYER_SECRET_KEY,
  IdentityRegistryContractArtifact,
  EmailRegistryContractArtifact,
  DevModuleContractArtifact,
  OBSIDION_DEPLOYER_SECRET_KEY,
  IdentityRegistryContractArtifact,
  EmailRegistryContractArtifact,
} from "@obsidion/kernel"
import { computePartialAddress } from "@aztec/stdlib/contract"
import { compAddrToAztecAddrStr } from "src/utils"
import { computePartialAddress } from "@aztec/stdlib/contract"
import { compAddrToAztecAddrStr } from "src/utils"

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

      // Clear EmailStorage data for accounts
      await EmailStorage.removeEmailFromRegistry(
        await compAddrToAztecAddrStr(account.completeAddress),
        await compAddrToAztecAddrStr(account.completeAddress),
      )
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

  // Clear LastJwkIdUpdateStorage data for current network
  const lastJwkIdUpdateCheck = localStorage.getItem(LAST_JWK_ID_UPDATE_CHECK_KEY)
  if (lastJwkIdUpdateCheck) {
    const parsedData = JSON.parse(lastJwkIdUpdateCheck)
    let network = NetworkStorage.getNetworkSync()

    if (network.id) {
      delete parsedData[network.id]
    } else {
      const networkId = await NetworkStorage.getNetworkId(network.nodeUrl)
      const networkId = await NetworkStorage.getNetworkId(network.nodeUrl)
      if (networkId) {
        delete parsedData[networkId]
      }
    }

    localStorage.setItem(LAST_JWK_ID_UPDATE_CHECK_KEY, JSON.stringify(parsedData))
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

  // Process contract registrations concurrently
  await Promise.all([
    // Obsidion deployer fpc
    (async () => {
      if (networkTo.type === NETWORK.TESTNET && addressesFrom.obsidionDeployerFPC) {
      if (networkTo.type === NETWORK.TESTNET && addressesFrom.obsidionDeployerFPC) {
        // obsidion deployer fpc
        const obsidionDeployerFPCContractMetadata = await pxeFrom.getContractMetadata(
          AztecAddress.fromString(addressesFrom.obsidionDeployerFPC),
        )

        if (!obsidionDeployerFPCContractMetadata.contractInstance) {
          console.log("No obsidion deployer fpc contract found for network:" + networkFrom.name)
          return
        }

        const accountContract = new ObsidionDeployerFPCContractClass(
          Fq.fromString(addressesFrom.obsidionDeployerFPCSigningKey),
        )
        const accountTo = await AccountManager.create(
          pxeTo,
          Fr.fromString(OBSIDION_DEPLOYER_SECRET_KEY),
          Fr.fromString(OBSIDION_DEPLOYER_SECRET_KEY),
          accountContract,
          obsidionDeployerFPCContractMetadata.contractInstance.salt,
        )
        await accountTo.register()
      }
    })(),

    // FPC
    (async () => {
      console.log("importing fpc")
      if (addressesFrom.fpcAddress) {
        const fpcContractInstanceExists = (
          await pxeTo.getContractMetadata(AztecAddress.fromString(addressesFrom.fpcAddress))
        ).contractInstance

        if (fpcContractInstanceExists) {
          console.log("FPC contract already registered for network:" + networkFrom.name)
          return
        }

        const fpcContractMetadata = await pxeFrom.getContractMetadata(
          AztecAddress.fromString(addressesFrom.fpcAddress),
        )

        if (!fpcContractMetadata.contractInstance) {
          console.log("No fpc contract found for network:" + networkFrom.name)
          return
        }

        await pxeTo.registerContract({
          instance: fpcContractMetadata.contractInstance,
          artifact: ObsidionDeployerFPCContractArtifact,
        })
      }
    })(),

    // Webauthn module
    (async () => {
      if (addressesFrom.webauthnModule) {
        const webauthnModuleContractInstanceExists = (
          await pxeTo.getContractMetadata(AztecAddress.fromString(addressesFrom.webauthnModule))
        ).contractInstance

        if (webauthnModuleContractInstanceExists) {
          console.log("Webauthn module contract already registered for network:" + networkFrom.name)
          return
        }

        const webauthnModuleContractMetadata = await pxeFrom.getContractMetadata(
          AztecAddress.fromString(addressesFrom.webauthnModule),
        )

        if (!webauthnModuleContractMetadata.contractInstance) {
          console.log("No webauthn module contract found for network:" + networkFrom.name)
          return
        }

        await pxeTo.registerContract({
          instance: webauthnModuleContractMetadata.contractInstance,
          artifact: WebauthnModuleContractArtifact,
        })
      }
    })(),

    // Webauthn module
    (async () => {
      if (addressesFrom.devModule) {
        const devModuleContractInstanceExists = (
          await pxeTo.getContractMetadata(AztecAddress.fromString(addressesFrom.devModule))
        ).contractInstance

        if (devModuleContractInstanceExists) {
          console.log("Dev module contract already registered for network:" + networkFrom.name)
          return
        }

        const devModuleContractMetadata = await pxeFrom.getContractMetadata(
          AztecAddress.fromString(addressesFrom.devModule),
        )

        if (!devModuleContractMetadata.contractInstance) {
          console.log("No dev module contract found for network:" + networkFrom.name)
          return
        }

        await pxeTo.registerContract({
          instance: devModuleContractMetadata.contractInstance,
          artifact: DevModuleContractArtifact,
        })
      }
    })(),

    // Webauthn module
    (async () => {
      if (addressesFrom.devModule) {
        const devModuleContractInstanceExists = (
          await pxeTo.getContractMetadata(AztecAddress.fromString(addressesFrom.devModule))
        ).contractInstance

        if (devModuleContractInstanceExists) {
          console.log("Dev module contract already registered for network:" + networkFrom.name)
          return
        }

        const devModuleContractMetadata = await pxeFrom.getContractMetadata(
          AztecAddress.fromString(addressesFrom.devModule),
        )

        if (!devModuleContractMetadata.contractInstance) {
          console.log("No dev module contract found for network:" + networkFrom.name)
          return
        }

        await pxeTo.registerContract({
          instance: devModuleContractMetadata.contractInstance,
          artifact: DevModuleContractArtifact,
        })
      }
    })(),

    // Tokens (already using Promise.all internally)
    (async () => {
      if (addressesFrom.tokens) {
        const TokenContractArtifact = (await import("@aztec/noir-contracts.js/Token"))
          .TokenContractArtifact
        await Promise.all(
          Object.entries(addressesFrom.tokens).map(async ([symbol, address]) => {
            const tokenContractInstanceExists = (
              await pxeTo.getContractMetadata(AztecAddress.fromString(address))
            ).contractInstance

            if (tokenContractInstanceExists) {
              console.log(
                `Token contract already registered for ${symbol} on network: ${networkFrom.name}`,
              )
              return
            }

            console.log("registering token", symbol, address)

            const tokenContractMetadata = await pxeFrom.getContractMetadata(
              AztecAddress.fromString(address),
            )

            if (!tokenContractMetadata.contractInstance) {
              console.log(`No token contract found for ${symbol} on network: ${networkFrom.name}`)
              return
            }

            await pxeTo.registerContract({
              instance: tokenContractMetadata.contractInstance,
              artifact: TokenContractArtifact,
            })
          }),
        )
      }
    })(),
  ])

  // local storage

  await AddressStorage.setAddressesByNetwork(networkTo.name, addressesFrom)
}

// sync only contract addresses except
// account: can be imported and fully recovred manually with passkey
// balances: can be fetched
// contacts: can be imported manually
// transactions: can be fetched
export const registerContractFromObsidionPXE = async (
  pxe: PXE,
  node: AztecNode,
  network: NetworkConfig,
) => {
  try {
    const addresses = await AddressStorage.getCurrentNetworkAddresses()
    console.log("addresses: ", addresses)

    if (!addresses) {
      console.log("No addresses found for network:" + network.name)
      return
    }

  // Process contract registrations concurrently
  await Promise.all([
    // Obsidion deployer fpc
    (async () => {
      if (network.type === NETWORK.TESTNET && addresses.obsidionDeployerFPC) {
        const obsidionDeployerFPCContractInstanceExists = (
          await pxe.getContractMetadata(AztecAddress.fromString(addresses.obsidionDeployerFPC))
        ).contractInstance

        let instance = null
        if (obsidionDeployerFPCContractInstanceExists) {
          console.log(
            "Obsidion Deployer FPC contract already registered for network:" + network.name,
          )
          return
        } else {
          instance = await node.getContract(AztecAddress.fromString(addresses.obsidionDeployerFPC))
          if (!instance) {
            console.log("No obsidion deployer fpc contract found for network:" + network.name)
            return
          }
          await pxe.registerContract({
            instance,
            artifact: ObsidionDeployerFPCContractArtifact,
          })
        }

        console.log("fetchedContract Obsidion Deployer FPC", instance)

        if (!instance) {
          console.log("No obsidion deployer fpc contract found for network:" + network.name)
          return
        }

        await pxe.registerAccount(
          Fr.fromString(OBSIDION_DEPLOYER_SECRET_KEY),
          await computePartialAddress(instance),
        )
      }
    })(),

      // // FPC
      // (async () => {
      //   console.log("importing fpc")
      //   if (addressesFrom.fpcAddress) {
      //     const fpcContractInstanceExists = (
      //       await pxe.getContractMetadata(AztecAddress.fromString(addressesFrom.fpcAddress))
      //     ).contractInstance

      //     if (fpcContractInstanceExists) {
      //       console.log("FPC contract already registered for network:" + network.name)
      //       return
      //     }

      //     const fpcContractMetadata = await pxe.getContractMetadata(
      //       AztecAddress.fromString(addressesFrom.fpcAddress),
      //     )

      //     if (!fpcContractMetadata.contractInstance) {
      //       console.log("No fpc contract found for network:" + network.name)
      //       return
      //     }

      //     const fetchedContract = await node.getContract(
      //       AztecAddress.fromString(addressesFrom.fpcAddress),
      //     )

      //     if (!fetchedContract) {
      //       console.log("No fpc contract found for network:" + network.name)
      //       return
      //     }

      //     await pxe.registerContract({
      //       instance: fetchedContract,
      //       artifact: ObsidionDeployerFPCContractArtifact,
      //     })
      //   }
      // })(),

      // Webauthn module
      (async () => {
        if (addresses.webauthnModule) {
          const webauthnModuleContractInstanceExists = (
            await pxe.getContractMetadata(AztecAddress.fromString(addresses.webauthnModule))
          ).contractInstance

          if (webauthnModuleContractInstanceExists) {
            console.log("Webauthn module contract already registered for network:" + network.name)
            return
          }

          const fetchedContract = await node.getContract(
            AztecAddress.fromString(addresses.webauthnModule),
          )

          if (!fetchedContract) {
            console.log("No webauthn module contract found for network:" + network.name)
            return
          }

          await pxe.registerContract({
            instance: fetchedContract,
            artifact: WebauthnModuleContractArtifact,
          })
        }
      })(),

      // Dev module
      (async () => {
        if (addresses.devModule) {
          const devModuleContractInstanceExists = (
            await pxe.getContractMetadata(AztecAddress.fromString(addresses.devModule))
          ).contractInstance

          if (devModuleContractInstanceExists) {
            console.log("Dev module contract already registered for network:" + network.name)
            return
          }

          const fetchedContract = await node.getContract(
            AztecAddress.fromString(addresses.devModule),
          )

          if (!fetchedContract) {
            console.log("No dev module contract found for network:" + network.name)
            return
          }

        await pxe.registerContract({
          instance: fetchedContract,
          artifact: DevModuleContractArtifact,
        })
      }
    })(),

    // Identity registry
    (async () => {
      if (addresses.identityRegistry) {
        const identityRegistryContractInstanceExists = (
          await pxe.getContractMetadata(AztecAddress.fromString(addresses.identityRegistry))
        ).contractInstance

        if (identityRegistryContractInstanceExists) {
          console.log("Identity registry contract already registered for network:" + network.name)
          return
        }

        const fetchedContract = await node.getContract(
          AztecAddress.fromString(addresses.identityRegistry),
        )

        if (!fetchedContract) {
          console.log("No identity registry contract found for network:" + network.name)
          return
        }

        await pxe.registerContract({
          instance: fetchedContract,
          artifact: IdentityRegistryContractArtifact,
        })
      }
    })(),

    // Email registry
    (async () => {
      if (addresses.emailRegistry) {
        const emailRegistryContractInstanceExists = (
          await pxe.getContractMetadata(AztecAddress.fromString(addresses.emailRegistry))
        ).contractInstance

        if (emailRegistryContractInstanceExists) {
          console.log("Email registry contract already registered for network:" + network.name)
          return
        }

        const fetchedContract = await node.getContract(
          AztecAddress.fromString(addresses.emailRegistry),
        )

        if (!fetchedContract) {
          console.log("No email registry contract found for network:" + network.name)
          return
        }

        await pxe.registerContract({
          instance: fetchedContract,
          artifact: EmailRegistryContractArtifact,
        })
      }
    })(),

      // Tokens (already using Promise.all internally)
      (async () => {
        if (addresses.tokens) {
          const TokenContractArtifact = (await import("@aztec/noir-contracts.js/Token"))
            .TokenContractArtifact
          await Promise.all(
            Object.entries(addresses.tokens).map(async ([symbol, address]) => {
              const tokenContractInstanceExists = (
                await pxe.getContractMetadata(AztecAddress.fromString(address))
              ).contractInstance

              if (tokenContractInstanceExists) {
                console.log(
                  `Token contract already registered for ${symbol} on network: ${network.name}`,
                )
                return
              }

              console.log("registering token", symbol, address)

              const fetchedContract = await node.getContract(AztecAddress.fromString(address))

              if (!fetchedContract) {
                console.log(`No token contract found for ${symbol} on network: ${network.name}`)
                return
              }

              await pxe.registerContract({
                instance: fetchedContract,
                artifact: TokenContractArtifact,
              })
            }),
          )
        }
      })(),

      // Email registry
      (async () => {
        if (addresses.emailRegistry) {
          const emailRegistryContractInstanceExists = (
            await pxe.getContractMetadata(AztecAddress.fromString(addresses.emailRegistry))
          ).contractInstance

          if (emailRegistryContractInstanceExists) {
            console.log("Email registry contract already registered for network:" + network.name)
            return
          }

          const fetchedContract = await node.getContract(
            AztecAddress.fromString(addresses.emailRegistry),
          )

          if (!fetchedContract) {
            console.log("No email registry contract found for network:" + network.name)
            return
          }

          await pxe.registerContract({
            instance: fetchedContract,
            artifact: EmailRegistryContractArtifact,
          })
        }
      })(),
    ])
  } catch (error) {
    console.error("Error registering contracts in registerContractFromObsidionPXE:", error)
  }
}
