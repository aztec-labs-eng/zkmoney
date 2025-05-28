import { AccountWallet, AztecAddress, deriveKeys, Fr, SendMethodOptions } from "@aztec/aztec.js"
import { IdentityRegistryContract } from "../artifacts/IdentityRegistry.js"
import { GasSettings } from "@aztec/stdlib/gas"
import {
  FEE_MULTIPLIER,
  RETRY_TRANSACTION_WAIT_OPTIONS,
  TESTNET_TIMEOUT,
} from "../utils/constants.js"
import { EventEmitter } from "eventemitter3"
import { createAsyncTransaction, isValidBool } from "../utils/helper.js"
import { IdentityTransactionResult } from "../utils/types.js"
import { simulatePublicCall } from "../utils/simulatePublic.js"
import { KernelAccountWalletWithKey } from "../kernel/KernelAccountWalletWithKey.js"
import { ContractService } from "./ContractService.js"
import { ContractBase } from "@aztec/aztec.js"

export interface ContractProofData {
  vkeys: {
    vkey_a: bigint[]
    vkey_b: bigint[]
    vkey_c: bigint[]
    vkey_d: bigint[]
  }
  proofs: {
    proof_a: bigint[]
    proof_b: bigint[]
    proof_c: bigint[]
    proof_d: bigint[]
  }
  vkey_hashes: {
    vkey_hash_a: bigint
    vkey_hash_b: bigint
    vkey_hash_c: bigint
    vkey_hash_d: bigint
  }
  public_inputs: {
    input_a: bigint[]
    input_b: bigint[]
    input_c: bigint[]
    input_d: bigint[]
  }
}

export class IdentityRegistryService extends EventEmitter {
  private admin: AccountWallet
  private identityRegistryAddress: AztecAddress | undefined
  private contractService: ContractService | undefined

  constructor(admin: AccountWallet, identityRegistryAddress?: AztecAddress) {
    super()
    this.admin = admin
    this.identityRegistryAddress = identityRegistryAddress

    // Try to get ContractService singleton instance
    try {
      this.contractService = ContractService.getInstance()

      if (this.contractService) {
        this.contractService.registerContractWithName("identityRegistry").catch((error) => {
          console.error("Failed to register contracts during initialization:", error)
        })
      }
    } catch (error) {
      console.log("ContractService not yet initialized, will try to fetch later if needed")
    }
  }

  public async getIdentityRegistry(
    identityRegistryAddress?: AztecAddress,
  ): Promise<IdentityRegistryContract | undefined> {
    // If address is provided in the params, use it
    if (identityRegistryAddress) {
      this.identityRegistryAddress = identityRegistryAddress
    }

    // If we don't have the address yet, try to get it directly from localStorage
    if (!this.identityRegistryAddress) {
      try {
        // Try to get the address from localStorage directly using the same pattern as AddressStorage
        if (typeof window !== "undefined" && window.localStorage) {
          const ADDRESS_STORAGE_KEY = "obsidion_addresses"
          const storedAddressesStr = localStorage.getItem(ADDRESS_STORAGE_KEY)

          if (storedAddressesStr) {
            const network = localStorage.getItem("obsidion_network")
              ? JSON.parse(localStorage.getItem("obsidion_network")!).name
              : "testnet"

            const addresses = JSON.parse(storedAddressesStr)
            const networkAddresses = addresses[network]

            if (networkAddresses && networkAddresses.identityRegistry) {
              console.log(
                `Retrieved Identity Registry address from localStorage: ${networkAddresses.identityRegistry}`,
              )
              this.identityRegistryAddress = AztecAddress.fromString(
                networkAddresses.identityRegistry,
              )
            }
          }
        }
      } catch (error) {
        console.log("Could not get address from localStorage, will try ContractService")
      }
    }

    // If we still have no address, try ContractService as fallback
    if (!this.identityRegistryAddress) {
      // Try to get ContractService if we don't have it yet
      if (!this.contractService) {
        try {
          this.contractService = ContractService.getInstance()
        } catch (error) {
          // If we still can't get the ContractService, we'll throw the normal error below
        }
      }

      if (this.contractService) {
        try {
          // Get address from ContractService
          this.identityRegistryAddress = await this.contractService.getContractAddress(
            "identityRegistry",
          )
          if (!this.identityRegistryAddress) {
            throw new Error("Identity registry address not found")
          }
          console.log(
            `Retrieved Identity Registry address from ContractService: ${this.identityRegistryAddress.toString()}`,
          )
        } catch (error) {
          console.error("Error fetching Identity Registry address from ContractService:", error)
        }
      }

      if (!this.identityRegistryAddress) {
        throw new Error("Identity registry address not found")
      }
    }

    // At this point we should have an address, try to create contract instance
    if (!this.contractService) {
      try {
        this.contractService = ContractService.getInstance()
      } catch (error) {
        console.error("Failed to get ContractService:", error)
        return undefined
      }
    }

    try {
      // First check if the contract is already registered with PXE
      try {
        // Check if the contract is registered with ContractService
        await this.contractService.registerContractWithName("identityRegistry")
        console.log("Successfully registered Identity Registry contract")

        // Now try to get the artifact and create instance
        const artifact = await this.contractService.getArtifactForContract("identityRegistry")
        const identityRegistryInstance = this.contractService.getContractWithArtifactAndAddress(
          this.identityRegistryAddress,
          this.admin,
          artifact,
        )
        return identityRegistryInstance
      } catch (registrationError) {
        console.error("Error registering contract:", registrationError)

        // If registration fails, try to get a contract directly
        try {
          // Try to get contract directly using the ContractService
          const identityRegistryInstance = await this.contractService.getContract(
            "identityRegistry",
            this.admin,
          )
          return identityRegistryInstance as IdentityRegistryContract
        } catch (directError) {
          console.error("Error getting contract directly:", directError)
          throw new Error("Failed to create Identity Registry contract instance")
        }
      }
    } catch (error) {
      console.error("Error creating Identity Registry contract instance:", error)
      return undefined
    }
  }

  public async deployIdentityRegistry(): Promise<IdentityRegistryContract> {
    try {
      const identityRegistrySecretKey = Fr.random()
      const identityRegistryPublicKeys = (await deriveKeys(identityRegistrySecretKey)).publicKeys

      if (!this.contractService) {
        this.contractService = ContractService.getInstance()
      }
      const artifact = await this.contractService.getArtifactForContract("identityRegistry")

      const contract = IdentityRegistryContract.deployWithPublicKeys(
        identityRegistryPublicKeys,
        this.admin,
        this.admin.getAddress(),
        artifact,
      )

      const deployed = await contract.send().deployed({
        timeout: TESTNET_TIMEOUT,
      })
      this.identityRegistryAddress = deployed.address
      return deployed
    } catch (error) {
      console.error("Error deploying identity registry:", error)
      throw error
    }
  }

  public async checkOtherUserZkID(
    account: KernelAccountWalletWithKey,
    address: AztecAddress,
  ): Promise<boolean> {
    const identityRegistry = await this.getIdentityRegistry()
    if (!identityRegistry) {
      throw new Error("Identity registry not found")
    }
    const args = [address.toField()]
    const valid = await this.simulateIsValidAddress(args, account, identityRegistry.address)
    return valid
  }

  public async checkExistingzkID(account: KernelAccountWalletWithKey): Promise<boolean> {
    const identityRegistry = await this.getIdentityRegistry()
    if (!identityRegistry) {
      throw new Error("Identity registry not found")
    }
    try {
      const args = [account.getAddress().toField()]
      const valid = await this.simulateIsValidAddress(args, account, identityRegistry.address)
      console.log("does zkid exist: ", valid)
      return valid
    } catch (error) {
      console.error("Error checking if zkID is valid:", error)
      throw error
    }
  }

  public async add_zkID(
    account: AccountWallet,
    contractProofData: ContractProofData,
    zk_id: bigint,
    options?: SendMethodOptions,
    identityRegistryAddress?: AztecAddress,
  ): Promise<IdentityTransactionResult> {
    this.emit("status", "initializing", 10)
    let identityRegistry
    if (identityRegistryAddress) {
      identityRegistry = await this.getIdentityRegistry(identityRegistryAddress)
    } else {
      identityRegistry = await this.getIdentityRegistry()
    }
    if (!identityRegistry) {
      throw new Error("Identity registry not found")
    }

    return createAsyncTransaction(
      // Initialize and send transaction
      async () => {
        try {
          console.log("Adding user to identity registry...")
          const sendOptions: SendMethodOptions = options ?? (await this.sendOptionsAdmin())

          this.emit("status", "proving and sending", 40)

          const tx = identityRegistry
            .withWallet(account)
            .methods.verify_zkID(contractProofData, zk_id, true, false)
            .send(sendOptions)

          const txHash = (await tx.getTxHash()).toString()
          console.log("txHash: ", txHash)

          return { tx, txHash }
        } catch (error: unknown) {
          if (error instanceof Error && error.message?.includes("authenticator not installed")) {
            throw new Error(
              "This account needs to be set up with authentication before registering an email. Please create a new account first.",
            )
          }
          console.error("Error adding zkID to registry initialization:", error)
          this.emit("status", "failed", 100, undefined)
          throw error
        }
      },
      // Wait for transaction completion
      async ({ tx, txHash }) => {
        try {
          this.emit("status", "mining", 80)

          await tx.wait({
            timeout: TESTNET_TIMEOUT,
          })

          this.emit("status", "success", 100, txHash)
          console.log("success adding")
          return { txHash }
        } catch (error) {
          console.error("Error adding zkID to registry during wait:", error)
          this.emit("status", "failed", 100, txHash)
          throw error
        }
      },
    )
  }

  public async remove_zkID_with_proof(
    account: AccountWallet,
    contractProofData: ContractProofData,
    zk_id: bigint,
    options?: SendMethodOptions,
  ): Promise<IdentityTransactionResult> {
    this.emit("status", "initializing", 10)
    const identityRegistry = await this.getIdentityRegistry()
    if (!identityRegistry) {
      throw new Error("Identity registry not found")
    }

    return createAsyncTransaction(
      // Initialize and send transaction
      async () => {
        try {
          console.log("Removing user from identity registry...")
          const sendOptions: SendMethodOptions = options ?? (await this.sendOptionsAdmin())

          this.emit("status", "proving and sending", 40)

          const tx = identityRegistry
            .withWallet(account)
            .methods.verify_zkID(contractProofData, zk_id, false, true)
            .send(sendOptions)

          const txHash = (await tx.getTxHash()).toString()

          return { tx, txHash }
        } catch (error) {
          console.error("Error removing zkID from registry initialization:", error)
          this.emit("status", "failed", 100, undefined)
          throw error
        }
      },
      // Wait for transaction completion
      async ({ tx, txHash }) => {
        try {
          this.emit("status", "mining", 80)

          await tx.wait({
            timeout: TESTNET_TIMEOUT,
          })

          this.emit("status", "success", 100, txHash)

          return { txHash }
        } catch (error) {
          console.error("Error removing zkID from registry during wait:", error)
          this.emit("status", "failed", 100, txHash)
          throw error
        }
      },
    )
  }

  public async remove_zkID_with_address(
    account: AccountWallet,
    options?: SendMethodOptions,
  ): Promise<IdentityTransactionResult> {
    this.emit("status", "initializing", 10)
    const identityRegistry = await this.getIdentityRegistry()
    if (!identityRegistry) {
      throw new Error("Identity registry not found")
    }

    return createAsyncTransaction(
      // Initialize and send transaction
      async () => {
        try {
          console.log("Removing user from identity registry...")
          const sendOptions: SendMethodOptions = options ?? (await this.sendOptionsAdmin())

          this.emit("status", "proving and sending", 40)

          const tx = identityRegistry
            .withWallet(account)
            .methods.remove_zkID_with_address()
            .send(sendOptions)

          const txHash = (await tx.getTxHash()).toString()

          return { tx, txHash }
        } catch (error) {
          console.error("Error removing zkID from registry initialization:", error)
          this.emit("status", "failed", 100, undefined)
          throw error
        }
      },
      // Wait for transaction completion
      async ({ tx, txHash }) => {
        try {
          this.emit("status", "mining", 80)

          await tx.wait({
            timeout: TESTNET_TIMEOUT,
          })

          this.emit("status", "success", 100, txHash)

          return { txHash }
        } catch (error) {
          console.error("Error removing zkID from registry during wait:", error)
          this.emit("status", "failed", 100, txHash)
          throw error
        }
      },
    )
  }

  public async is_valid_zkID(
    account: KernelAccountWalletWithKey | AccountWallet,
    zk_id: bigint,
  ): Promise<boolean> {
    const identityRegistry = await this.getIdentityRegistry()
    if (!identityRegistry) {
      throw new Error("Identity registry not found")
    }
    try {
      let isValid: boolean
      if (account instanceof KernelAccountWalletWithKey) {
        //turn zkid from string to 0x bigint
        const args = [Fr.fromString(zk_id.toString())]
        isValid = await this.simulatePublicIsValidZkID(args, account, identityRegistry.address)
      } else {
        isValid = await identityRegistry.methods.is_valid_zkID(zk_id).simulate()
      }
      console.log("isValid: ", isValid)
      return isValid
    } catch (error) {
      console.error("Error checking if zkID is valid:", error)
      throw error
    }
  }

  public async get_address_from_zkID(
    account: KernelAccountWalletWithKey | AccountWallet,
    zk_id: bigint,
  ): Promise<AztecAddress> {
    const identityRegistry = await this.getIdentityRegistry()
    if (!identityRegistry) {
      throw new Error("Identity registry not found")
    }

    try {
      let address: AztecAddress
      if (account instanceof KernelAccountWalletWithKey) {
        const args = [Fr.fromString(zk_id.toString())]
        const response = await this.simulatePublicGetAddressFromZkID(
          args,
          account,
          identityRegistry.address,
        )
        if (!response) {
          throw new Error("Failed to simulate public get_address_from_zkID")
        }
        const initResponse = response.toString()
        address = AztecAddress.fromString(initResponse)
      } else {
        address = await identityRegistry
          .withWallet(account)
          .methods.get_address_from_zkID(zk_id)
          .simulate()
      }
      console.log("address: ", address)
      return address
    } catch (error) {
      console.error("Error getting address from zkID:", error)
      throw error
    }
  }

  public async get_zkID_from_address(
    account: KernelAccountWalletWithKey | AccountWallet,
  ): Promise<any> {
    const identityRegistry = await this.getIdentityRegistry()
    if (!identityRegistry) {
      throw new Error("Identity registry not found")
    }

    try {
      let zkID: Fr
      const address = account.getAddress()
      if (account instanceof KernelAccountWalletWithKey) {
        const args = [address.toField()]
        const response = await this.simulatePublicGetZkIDFromAddress(
          args,
          account,
          identityRegistry.address,
        )
        if (!response) {
          throw new Error("Failed to simulate public get_zkID_from_address")
        }
        const initResponse = response.toString()
        zkID = Fr.fromString(initResponse)
      } else {
        zkID = await identityRegistry
          .withWallet(account)
          .methods.get_zkID_from_address(address)
          .simulate()
        console.log("zkID: ", zkID)
        return zkID
      }
    } catch (error) {
      console.error("Error getting zkID from address:", error)
      throw error
    }
  }

  private async simulatePublicIsValidZkID(
    args: Fr[],
    account: KernelAccountWalletWithKey,
    contractAddress: AztecAddress,
  ): Promise<boolean> {
    const identityRegistry = await this.getIdentityRegistry()
    if (!identityRegistry) {
      throw new Error("Identity registry not found")
    }
    const functionSignature = "is_valid_zkID(Field)"
    const response = await simulatePublicCall(
      account,
      identityRegistry.artifact,
      functionSignature,
      contractAddress,
      args,
    )
    if (!response) {
      throw new Error("Failed to simulate public is_valid_zkID")
    }
    const valid = isValidBool(response)
    return valid
  }

  private async simulatePublicGetZkIDFromAddress(
    args: Fr[],
    account: KernelAccountWalletWithKey,
    contractAddress: AztecAddress,
  ): Promise<Fr[][]> {
    const identityRegistry = await this.getIdentityRegistry()
    if (!identityRegistry) {
      throw new Error("Identity registry not found")
    }
    const functionSignature = "get_zkID_from_address((Field))"
    const response = await simulatePublicCall(
      account,
      identityRegistry.artifact,
      functionSignature,
      contractAddress,
      args,
    )
    if (!response) {
      throw new Error("Failed to simulate public get_zkID_from_address")
    }
    return response
  }

  private async simulatePublicGetAddressFromZkID(
    args: Fr[],
    account: KernelAccountWalletWithKey,
    contractAddress: AztecAddress,
  ): Promise<Fr[][]> {
    const identityRegistry = await this.getIdentityRegistry()
    if (!identityRegistry) {
      throw new Error("Identity registry not found")
    }
    const functionSignature = "get_address_from_zkID((Field))"
    const response = await simulatePublicCall(
      account,
      identityRegistry.artifact,
      functionSignature,
      contractAddress,
      args,
    )
    if (!response) {
      throw new Error("Failed to simulate public get_address_from_zkID")
    }
    console.log("response: ", response)
    return response
  }

  private async simulateIsValidAddress(
    args: Fr[],
    account: KernelAccountWalletWithKey,
    contractAddress: AztecAddress,
  ): Promise<boolean> {
    const identityRegistry = await this.getIdentityRegistry()
    if (!identityRegistry) {
      throw new Error("Identity registry not found")
    }
    const functionSignature = "is_valid_address((Field))"
    const response = await simulatePublicCall(
      account,
      identityRegistry.artifact,
      functionSignature,
      contractAddress,
      args,
    )
    if (!response) {
      throw new Error("Failed to simulate public is_valid_address")
    }
    const valid = isValidBool(response)
    return valid
  }

  private async sendOptionsAdmin(options?: SendMethodOptions) {
    const sendOptions: SendMethodOptions = options ?? {
      fee: {
        gasSettings: GasSettings.default({
          maxFeesPerGas: (await this.admin.getCurrentBaseFees()).mul(FEE_MULTIPLIER),
        }),
      },
      nonce: Fr.random(),
      cancellable: true,
    }

    return sendOptions
  }
}
