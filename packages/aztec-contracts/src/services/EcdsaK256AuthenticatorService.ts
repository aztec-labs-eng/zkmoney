import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { BaseAccount } from "@aztec/aztec.js/account"
import { assert } from "ts-essentials"
import { ExecutionPayload } from "@aztec/stdlib/tx"
import { ObsidionAuthenticatorService } from "./interfaces.js"
import {
  EcdsaKAuthenticator,
  ObsidionAuthenticatorInterface,
} from "../obsidion/authenticators/index.js"
import { ContractService, DEFAULT_CONTRACTS } from "./index.js"
import { EcdsaK256ModuleContract } from "../artifacts/EcdsaK256Module.js"
import { ObsidionWallet } from "../obsidion/index.js"
import { DeployOptions } from "@aztec/aztec.js/contracts"

let contractRegistrationInProgress = false
let deploymentInProgress: Promise<EcdsaK256ModuleContract | undefined> | null = null

/**
 * Storage interface for EcdsaK256 authenticator service
 */
export interface IEcdsaK256AuthenticatorServiceStorage {
  getEcdsaK256KeyForCurrentAccount(): Promise<Buffer | undefined>
  setEcdsaK256KeyForCurrentAccount(key: Buffer | undefined): Promise<void>
}

export class EcdsaK256AuthenticatorService implements ObsidionAuthenticatorService {
  private contractService: ContractService = ContractService.getInstance()
  private wallet: ObsidionWallet
  private deployer: BaseAccount
  private ecdsaK256ModuleAddress: AztecAddress | undefined
  private authenticator: EcdsaKAuthenticator | undefined
  private storage: IEcdsaK256AuthenticatorServiceStorage

  constructor(
    wallet: ObsidionWallet,
    deployer: BaseAccount,
    storage: IEcdsaK256AuthenticatorServiceStorage,
  ) {
    this.deployer = deployer
    this.wallet = wallet
    this.storage = storage

    // Try to register contract with ContractService
    try {
      if (!contractRegistrationInProgress) {
        contractRegistrationInProgress = true
        this.contractService
          .registerContractWithName(DEFAULT_CONTRACTS.ecdsaK256Module)
          .catch((error) => {
            console.error("Failed to register ECDSA K256 module during initialization:", error)
          })
      }
    } catch (error) {
      console.log("ContractService not yet initialized, will try to fetch later if needed")
    }
  }

  /**
   * Deploy a new ECDSA K256 module contract.
   * Returns the deployed contract instance.
   * Handles deduplication of concurrent deployments.
   * Updates the internal module address and stores it in ContractService.
   *
   * @param options - Optional deploy options (from, skipInstancePublication, etc.)
   * @returns The deployed contract
   */
  public async deployModule(options?: DeployOptions): Promise<EcdsaK256ModuleContract | undefined> {
    // If deployment already in progress, wait for it
    if (deploymentInProgress) {
      console.log("ECDSA K256 module deployment already in progress, waiting...")
      return deploymentInProgress
    }

    // Start deployment and store the promise globally
    deploymentInProgress = this._deployModuleInternal(options)

    try {
      const contract = await deploymentInProgress
      return contract
    } finally {
      // Clear the global deployment promise when done
      deploymentInProgress = null
    }
  }

  private async _deployModuleInternal(
    options?: DeployOptions,
  ): Promise<EcdsaK256ModuleContract | undefined> {
    console.debug("deployEcdsaK256Module...")

    try {
      const artifact = await this.contractService.getArtifactForContract(
        DEFAULT_CONTRACTS.ecdsaK256Module,
      )
      const defaultOptions = options
        ? options
        : await this.wallet.getDefaultPaymentOptions(this.deployer.getAddress(), true)
      const contract = (
        await EcdsaK256ModuleContract.deploy(this.wallet, artifact).send(defaultOptions).wait()
      ).contract

      // Update internal address and store in ContractService
      this.ecdsaK256ModuleAddress = contract.address
      await this.contractService.setContractAddress(
        DEFAULT_CONTRACTS.ecdsaK256Module,
        contract.address,
      )

      return contract
    } catch (error) {
      console.error("Error deploying ECDSA K256 module: ", error)
    }
  }

  public async getAuthenticator(): Promise<EcdsaKAuthenticator | undefined> {
    if (this.authenticator) {
      return this.authenticator
    }

    if (!this.ecdsaK256ModuleAddress) {
      return undefined
    }

    const authKey = await this.storage.getEcdsaK256KeyForCurrentAccount()
    if (!authKey) {
      return undefined
    }

    this.authenticator = new EcdsaKAuthenticator(this.ecdsaK256ModuleAddress, authKey)
    return this.authenticator
  }

  public clearAuthenticator() {
    this.authenticator = undefined
    this.storage.setEcdsaK256KeyForCurrentAccount(undefined)
  }

  public async getSecretKey(): Promise<Fr | undefined> {
    // For ECDSA K256, we don't have a separate secret key (the auth key is the signing key)
    // Return undefined as the secret key is managed elsewhere
    throw new Error("ECDSA K256 authenticator does not support a secret key")
  }

  // Only used in create flow - always generates a fresh key
  public async createAuthenticator(
    addressIndex: string,
    secretKey: string,
    _updateStatus?: (status: string) => void,
  ): Promise<ObsidionAuthenticatorInterface | undefined> {
    assert(
      this.ecdsaK256ModuleAddress,
      "No ECDSA K256 module address found. Call deployModule() first.",
    )

    // Always generate fresh key for create flow
    const authKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()

    this.authenticator = new EcdsaKAuthenticator(this.ecdsaK256ModuleAddress, authKey)
    await this.storage.setEcdsaK256KeyForCurrentAccount(authKey)
    return this.authenticator
  }

  // Only used in import flow
  public async recoverAuthenticator(): Promise<
    { authenticator: ObsidionAuthenticatorInterface; secretkey?: string } | undefined
  > {
    assert(
      this.ecdsaK256ModuleAddress,
      "No ECDSA K256 module address found. Call deployModule() first.",
    )

    const authKey = await this.storage.getEcdsaK256KeyForCurrentAccount()
    if (!authKey) {
      return undefined
    }

    this.authenticator = new EcdsaKAuthenticator(this.ecdsaK256ModuleAddress, authKey)
    return {
      authenticator: this.authenticator,
    }
  }

  // ========================
  // Contract Query Methods
  // ========================

  /**
   * Get the next available pubkey index from the authenticator module.
   * Scans indices 0-29 and returns the first uninitialized slot.
   * 
   * After nuke-lazy refactor: index 0 is now valid (no longer reserved).
   *
   * @param authenticatorAddress - The authenticator module address
   * @param accountAddress - The account address for which to get the pubkey index
   * @returns The next available pubkey index (>= 0)
   */
  public async getLatestPubkeyIndex(
    accountAddress: AztecAddress,
    authenticatorAddress?: AztecAddress,
  ): Promise<bigint> {
    const targetAddress = authenticatorAddress ?? this.ecdsaK256ModuleAddress
    if (!targetAddress) {
      throw new Error(
        "No module address available. Call deployModule() first or provide an address.",
      )
    }

    try {
      const artifact = await this.contractService.getArtifactForContract(
        DEFAULT_CONTRACTS.ecdsaK256Module,
      )
      const contract = await EcdsaK256ModuleContract.at(targetAddress, artifact, this.wallet)

      const result = await contract.methods.get_latest_pubkey_index(accountAddress).simulate({
        from: accountAddress,
      })

      return result
    } catch (error) {
      console.error("Error getting latest pubkey index via EcdsaK256 service:", error)
      // Default to 0 if query fails (first available index)
      return 0n
    }
  }

  /**
   * Find the index of a specific pubkey in the authenticator module.
   * Returns undefined if the pubkey is not installed.
   * 
   * After nuke-lazy refactor: the contract returns (found: bool, index: Field).
   * Index 0 is now a valid pubkey index.
   *
   * @param authenticatorAddress - The authenticator module address
   * @param accountAddress - The account address for which to find the pubkey
   * @param pubkeyX - X coordinate of the pubkey (32 bytes)
   * @param pubkeyY - Y coordinate of the pubkey (32 bytes)
   * @returns The pubkey index if found, undefined if not installed
   */
  public async getPubkeyIndex(
    accountAddress: AztecAddress,
    pubkeyX: Buffer,
    pubkeyY: Buffer,
    authenticatorAddress?: AztecAddress,
  ): Promise<bigint | undefined> {
    console.log("[EcdsaK256AuthenticatorService] Getting pubkey index for account:")

    const targetAddress = authenticatorAddress ?? this.ecdsaK256ModuleAddress
    if (!targetAddress) {
      throw new Error(
        "No module address available. Call deployModule() first or provide an address.",
      )
    }

    try {
      const artifact = await this.contractService.getArtifactForContract(
        DEFAULT_CONTRACTS.ecdsaK256Module,
      )
      const contract = EcdsaK256ModuleContract.at(targetAddress, artifact, this.wallet)

      // Convert pubkey bytes to bigint arrays
      const xArray = Array.from(pubkeyX).map((b) => BigInt(b))
      const yArray = Array.from(pubkeyY).map((b) => BigInt(b))

      // After nuke-lazy: returns (found: bool, index: Field)
      const result: [boolean, bigint] = await contract.methods
        .get_pubkey_index(accountAddress, xArray, yArray)
        .simulate({
          from: accountAddress,
        })

      const [found, index] = result

      // Return undefined if not found, otherwise return the index
      if (!found) {
        return undefined
      }

      return index
    } catch (error) {
      console.error("Error getting pubkey index via EcdsaK256 service:", error)
      return undefined
    }
  }

  async isUninstalled(
    accountAddress: AztecAddress,
    pubkeyIndex: bigint,
    authenticatorAddress?: AztecAddress,
  ): Promise<boolean> {
    const targetAddress = authenticatorAddress ?? this.ecdsaK256ModuleAddress
    if (!targetAddress) {
      throw new Error(
        "No module address available. Call deployModule() first or provide an address.",
      )
    }
    try {
      const artifact = await this.contractService.getArtifactForContract(
        DEFAULT_CONTRACTS.ecdsaK256Module,
      )
      const contract = EcdsaK256ModuleContract.at(targetAddress, artifact, this.wallet)

      const result: boolean = await contract.methods
        .is_uninstalled(accountAddress, pubkeyIndex)
        .simulate({
          from: accountAddress,
        })
      return result
    } catch (error) {
      console.error("Error checking if pubkey is uninstalled via EcdsaK256 service:", error)
      return false
    }
  }
  // ========================
  // Contract Call Methods
  // ========================

  /**
   * Create an install call payload to install a pubkey on the authenticator module.
   *
   * @param pubkeyX - X coordinate of the pubkey (32 bytes)
   * @param pubkeyY - Y coordinate of the pubkey (32 bytes)
   * @param pubkeyIndex - The index to install the pubkey at
   * @returns ExecutionPayload for the install call
   */
  public async getInstallCall(
    pubkeyX: Buffer,
    pubkeyY: Buffer,
    pubkeyIndex: bigint,
    authenticatorAddress?: AztecAddress,
  ): Promise<ExecutionPayload> {
    const targetAddress = authenticatorAddress ?? this.ecdsaK256ModuleAddress
    if (!targetAddress) {
      throw new Error(
        "No module address available. Call deployModule() first or provide an address.",
      )
    }

    const artifact = await this.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.ecdsaK256Module,
    )
    const contract = await EcdsaK256ModuleContract.at(targetAddress, artifact, this.wallet)

    // Convert pubkey bytes to Fr arrays
    const xArray = Array.from(pubkeyX).map((b) => BigInt(b))
    const yArray = Array.from(pubkeyY).map((b) => BigInt(b))

    return contract.methods.install(xArray, yArray, pubkeyIndex).request()
  }

  /**
   * Create an uninstall call payload to uninstall a pubkey from the authenticator module.
   *
   * @param authenticatorAddress - The authenticator module address
   * @param pubkeyIndex - The index of the pubkey to uninstall
   * @returns ExecutionPayload for the uninstall call
   */
  public async getUninstallCall(
    pubkeyIndex: bigint,
    authenticatorAddress?: AztecAddress,
  ): Promise<ExecutionPayload> {
    const targetAddress = authenticatorAddress ?? this.ecdsaK256ModuleAddress
    if (!targetAddress) {
      throw new Error(
        "No module address available. Call deployModule() first or provide an address.",
      )
    }

    const artifact = await this.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.ecdsaK256Module,
    )
    const contract = await EcdsaK256ModuleContract.at(targetAddress, artifact, this.wallet)

    return contract.methods.uninstall(pubkeyIndex).request()
  }
}

/**
 * Node.js storage implementation for ECDSA K256 authenticator service
 */
export class EcdsaK256AuthenticatorServiceStorageNode
  implements IEcdsaK256AuthenticatorServiceStorage
{
  private ecdsaK256Key: Buffer | undefined

  async getEcdsaK256KeyForCurrentAccount(): Promise<Buffer | undefined> {
    return this.ecdsaK256Key
  }

  async setEcdsaK256KeyForCurrentAccount(key: Buffer): Promise<void> {
    this.ecdsaK256Key = key
  }
}

export const createEcdsaK256AuthenticatorService = (
  wallet: ObsidionWallet,
  deployer: BaseAccount,
  browserStorage?: IEcdsaK256AuthenticatorServiceStorage,
) => {
  const hasWindow = typeof window !== "undefined"
  if (hasWindow && browserStorage) {
    return new EcdsaK256AuthenticatorService(wallet, deployer, browserStorage)
  } else if (hasWindow && !browserStorage) {
    throw new Error("EcdsaK256AuthenticatorServiceStorage not provided")
  } else if (!hasWindow && browserStorage) {
    throw new Error("EcdsaK256AuthenticatorServiceStorage can't be used in node environment")
  } else {
    return new EcdsaK256AuthenticatorService(
      wallet,
      deployer,
      new EcdsaK256AuthenticatorServiceStorageNode(),
    )
  }
}
