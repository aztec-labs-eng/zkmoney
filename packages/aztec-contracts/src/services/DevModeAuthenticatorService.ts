import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/foundation/fields"
import { BaseAccount } from "@aztec/aztec.js/account"
import { assert } from "ts-essentials"
import { ExecutionPayload } from "@aztec/entrypoints/payload"
import { IDevModeAuthenticatorServiceStorage, ObsidionAuthenticatorService } from "./interfaces.js"
import {
  DevAuthenticator,
  ObsidionAuthenticatorInterface,
} from "../obsidion/authenticators/index.js"
import { ContractService, DEFAULT_CONTRACTS } from "./index.js"
import { DevModuleContract } from "../artifacts/DevModule.js"
import { ObsidionWallet } from "../obsidion/index.js"
import { DeployOptions } from "@aztec/aztec.js/contracts"

let deploymentInProgress: Promise<DevModuleContract | undefined> | null = null
let contractRegistrationInProgress = false

export class DevModeAuthenticatorService implements ObsidionAuthenticatorService {
  private contractService: ContractService = ContractService.getInstance()
  private wallet: ObsidionWallet | undefined
  private deployer: BaseAccount | undefined
  private devModuleAddress: AztecAddress | undefined
  private authenticator: DevAuthenticator | undefined
  private storage: IDevModeAuthenticatorServiceStorage

  constructor(
    storage: IDevModeAuthenticatorServiceStorage,
    options: { wallet?: ObsidionWallet; deployer?: BaseAccount },
  ) {
    this.storage = storage
    this.deployer = options.deployer
    this.wallet = options.wallet

    // Try to get ContractService singleton instance
    try {
      if (!contractRegistrationInProgress) {
        contractRegistrationInProgress = true
        this.contractService
          .registerContractWithName(DEFAULT_CONTRACTS.devModule)
          .catch((error) => {
            console.error("Failed to register contracts during initialization:", error)
          })
      }
    } catch (error) {
      console.log("ContractService not yet initialized, will try to fetch later if needed")
    }
  }

  /**
   * Deploy a new Dev module contract.
   * Returns the deployed contract instance.
   * Handles deduplication of concurrent deployments.
   * Updates the internal module address and stores it in ContractService.
   *
   * @param options - Optional deploy options (from, skipInstancePublication, etc.)
   * @returns The deployed contract
   */
  public async deployModule(options?: DeployOptions): Promise<DevModuleContract | undefined> {
    // If deployment already in progress, wait for it
    if (deploymentInProgress) {
      console.log("Dev module deployment already in progress, waiting...")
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
  ): Promise<DevModuleContract | undefined> {
    console.debug("deployDevModule...")

    if (!this.deployer) {
      throw new Error("Deployer not initialized")
    }

    if (!this.wallet) {
      throw new Error("Wallet not initialized")
    }

    try {
      const artifact = await this.contractService.getArtifactForContract(
        DEFAULT_CONTRACTS.devModule,
      )
      const defaultOptions = options
        ? options
        : await this.wallet.getDefaultPaymentOptions(this.deployer.getAddress(), true)
      const contract = (
        await DevModuleContract.deploy(this.wallet, artifact).send(defaultOptions).wait()
      ).contract

      // Update internal address and store in ContractService
      this.devModuleAddress = contract.address
      await this.contractService.setContractAddress(DEFAULT_CONTRACTS.devModule, contract.address)

      return contract
    } catch (error) {
      console.error("Error deploying dev module: ", error)
    }
  }

  public async getAuthenticator(): Promise<DevAuthenticator | undefined> {
    if (this.authenticator) {
      return this.authenticator
    }

    if (!this.devModuleAddress) {
      return undefined
    }

    return new DevAuthenticator(this.devModuleAddress, Buffer.from([]))
  }

  public clearAuthenticator() {
    this.authenticator = undefined
  }

  public async getSecretKey(): Promise<Fr | undefined> {
    const devKey = await this.storage.getDevKeyForCurrentAccount()
    if (!devKey) return
    return Fr.fromString(devKey)
  }

  // only used in create flow
  public async createAuthenticator(
    addressIndex: string,
    secretKey: string,
    _updateStatus?: (status: string) => void,
  ): Promise<ObsidionAuthenticatorInterface | undefined> {
    assert(this.devModuleAddress, "No dev module address found. Call deployModule() first.")

    this.authenticator = new DevAuthenticator(this.devModuleAddress, Buffer.from([]))
    return this.authenticator
  }

  /// only used in import flow
  public async recoverAuthenticator(): Promise<
    { authenticator: ObsidionAuthenticatorInterface; secretkey?: string } | undefined
  > {
    assert(this.devModuleAddress, "No dev module address found. Call deployModule() first.")

    const devKey = await this.storage.getDevKeyForCurrentAccount()
    assert(devKey, "No dev key found")

    this.authenticator = new DevAuthenticator(this.devModuleAddress, Buffer.from([]))
    return {
      authenticator: this.authenticator,
      secretkey: devKey,
    }
  }

  // ========================
  // Contract Query Methods
  // ========================

  /**
   * Get the next available pubkey index from the authenticator module.
   * DevModule doesn't track pubkeys, so this always returns 1.
   *
   * @param accountAddress - The account address for which to get the pubkey index
   * @param authenticatorAddress - Optional: defaults to service's current module address
   * @returns The next available pubkey index (always 1 for DevModule)
   */
  public async getLatestPubkeyIndex(
    accountAddress: AztecAddress,
    authenticatorAddress?: AztecAddress,
  ): Promise<Fr> {
    // DevModule doesn't track pubkeys, always return 1
    return new Fr(1)
  }

  /**
   * Find the index of a specific pubkey in the authenticator module.
   * DevModule doesn't track pubkeys, so this always returns undefined.
   *
   * @param accountAddress - The account address for which to find the pubkey
   * @param pubkeyX - X coordinate of the pubkey (32 bytes)
   * @param pubkeyY - Y coordinate of the pubkey (32 bytes)
   * @param authenticatorAddress - Optional: defaults to service's current module address
   * @returns undefined (DevModule doesn't track pubkeys)
   */
  public async getPubkeyIndex(
    accountAddress: AztecAddress,
    pubkeyX: Buffer,
    pubkeyY: Buffer,
    authenticatorAddress?: AztecAddress,
  ): Promise<Fr | undefined> {
    // DevModule doesn't track pubkeys
    return undefined
  }

  // ========================
  // Contract Call Methods
  // ========================

  /**
   * Create an install call payload to install a pubkey on the authenticator module.
   * DevModule has a no-op install, but we provide the call for interface compatibility.
   *
   * @param pubkeyX - X coordinate of the pubkey (32 bytes)
   * @param pubkeyY - Y coordinate of the pubkey (32 bytes)
   * @param pubkeyIndex - The index to install the pubkey at
   * @param authenticatorAddress - Optional: defaults to service's current module address
   * @returns ExecutionPayload for the install call
   */
  public async getInstallCall(
    pubkeyX: Buffer,
    pubkeyY: Buffer,
    pubkeyIndex: Fr,
    authenticatorAddress?: AztecAddress,
  ): Promise<ExecutionPayload> {
    const targetAddress = authenticatorAddress ?? this.devModuleAddress
    if (!targetAddress) {
      throw new Error(
        "No module address available. Call deployModule() first or provide an address.",
      )
    }

    if (!this.wallet) {
      throw new Error("Wallet not initialized")
    }

    const artifact = await this.contractService.getArtifactForContract(DEFAULT_CONTRACTS.devModule)
    const contract = await DevModuleContract.at(targetAddress, artifact, this.wallet)

    // Convert pubkey bytes to bigint arrays
    const xArray = Array.from(pubkeyX).map((b) => BigInt(b))
    const yArray = Array.from(pubkeyY).map((b) => BigInt(b))

    return contract.methods.install(xArray, yArray, pubkeyIndex).request()
  }

  /**
   * Create an uninstall call payload to uninstall a pubkey from the authenticator module.
   * DevModule has a no-op uninstall.
   *
   * @param pubkeyIndex - The index of the pubkey to uninstall
   * @param authenticatorAddress - Optional: defaults to service's current module address
   * @returns ExecutionPayload for the uninstall call
   */
  public async getUninstallCall(
    pubkeyIndex: Fr,
    authenticatorAddress?: AztecAddress,
  ): Promise<ExecutionPayload> {
    const targetAddress = authenticatorAddress ?? this.devModuleAddress
    if (!targetAddress) {
      throw new Error(
        "No module address available. Call deployModule() first or provide an address.",
      )
    }

    if (!this.wallet) {
      throw new Error("Wallet not initialized")
    }

    const artifact = await this.contractService.getArtifactForContract(DEFAULT_CONTRACTS.devModule)
    const contract = await DevModuleContract.at(targetAddress, artifact, this.wallet)

    return contract.methods.uninstall(pubkeyIndex.toBigInt()).request()
  }
}

export class DevModeAuthenticatorServiceStorageNode implements IDevModeAuthenticatorServiceStorage {
  private devModuleAddress: AztecAddress | undefined
  private devKey: string | undefined

  getDevModuleAddress(): AztecAddress | undefined {
    return this.devModuleAddress
  }

  setDevModuleAddress(address: AztecAddress) {
    this.devModuleAddress = address
  }

  async getDevKeyForCurrentAccount(): Promise<string | undefined> {
    return this.devKey
  }

  setDevKeyForCurrentAccount(key: string) {
    this.devKey = key
  }
}

export const createDevModeAuthenticatorService = (options: {
  browserStorage?: IDevModeAuthenticatorServiceStorage
  wallet?: ObsidionWallet
  deployer?: BaseAccount
}) => {
  const hasWindow = typeof window !== "undefined"
  if (hasWindow && options.browserStorage) {
    return new DevModeAuthenticatorService(options.browserStorage, {
      wallet: options.wallet,
      deployer: options.deployer,
    })
  } else if (hasWindow && !options.browserStorage) {
    throw new Error("DevModeAuthenticatorServiceStorageBrowser not provided")
  } else if (!hasWindow && options.browserStorage) {
    throw new Error("DevModeAuthenticatorServiceStorageBrowser can't be used in node environment")
  } else {
    return new DevModeAuthenticatorService(new DevModeAuthenticatorServiceStorageNode(), {
      wallet: options.wallet,
      deployer: options.deployer,
    })
  }
}
