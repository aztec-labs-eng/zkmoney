import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/foundation/fields"
import { BaseAccount } from "@aztec/aztec.js/account"
import { assert } from "ts-essentials"
import { IDevModeAuthenticatorServiceStorage, ObsidionAuthenticatorService } from "./interfaces.js"
import {
  DevAuthenticator,
  ObsidionAuthenticatorInterface,
} from "../obsidion/authenticators/index.js"
import { ContractService, DEFAULT_CONTRACTS } from "./index.js"
import { DevModuleContract } from "../artifacts/DevModule.js"
import { ObsidionWallet } from "../obsidion/index.js"
import { SendInteractionOptions } from "@aztec/aztec.js/contracts"

let deploymentInProgress: Promise<AztecAddress | undefined> | null = null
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

  // TODO: think deployment shouldn't be part of this
  // in sandbox, it should be deployed in initialization phrase like other contracts.
  // otherwise, there might be a case where this service tries to deploy new dev module on testnet.
  public async getModuleAddress(): Promise<AztecAddress | undefined> {
    if (this.devModuleAddress) {
      return this.devModuleAddress
    }

    const storedAddress = await this.contractService.getContractAddress(DEFAULT_CONTRACTS.devModule)
    if (storedAddress) {
      this.devModuleAddress = storedAddress
      return storedAddress
    }

    if (deploymentInProgress) {
      console.log("Dev module deployment already in progress, waiting...")
      return deploymentInProgress
    }

    // Start deployment and store the promise globally
    deploymentInProgress = this.deployModule()

    try {
      const moduleAddress = await deploymentInProgress
      if (!moduleAddress) return undefined

      this.devModuleAddress = moduleAddress
      await this.contractService.setContractAddress(DEFAULT_CONTRACTS.devModule, moduleAddress)

      return moduleAddress
    } finally {
      // Clear the global deployment promise when done
      deploymentInProgress = null
    }
  }

  private async deployModule(options?: SendInteractionOptions): Promise<AztecAddress | undefined> {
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
      options =
        options ?? (await this.wallet.getDefaultPaymentOptions(this.deployer.getAddress(), true))
      const devModuleAddress = (
        await DevModuleContract.deploy(this.wallet, artifact).send(options).wait()
      ).contract.address

      return devModuleAddress
    } catch (error) {
      console.error("Error deploying dev module: ", error)
    }
  }

  public async getAuthenticator(): Promise<DevAuthenticator | undefined> {
    if (this.authenticator) {
      return this.authenticator
    }

    const devModuleAddress = await this.getModuleAddress()
    assert(devModuleAddress, "No dev module address found")

    return new DevAuthenticator(devModuleAddress, Buffer.from([]))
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
  ): Promise<ObsidionAuthenticatorInterface | undefined> {
    const devModuleAddress = await this.getModuleAddress()
    assert(devModuleAddress, "No dev module address found")

    this.authenticator = new DevAuthenticator(devModuleAddress, Buffer.from([]))
    return this.authenticator
  }

  /// only used in import flow
  public async recoverAuthenticator(): Promise<
    { authenticator: ObsidionAuthenticatorInterface; secretkey?: string } | undefined
  > {
    const devModuleAddress = await this.getModuleAddress()
    assert(devModuleAddress, "No dev module address found")

    const devKey = await this.storage.getDevKeyForCurrentAccount()
    assert(devKey, "No dev key found")

    this.authenticator = new DevAuthenticator(devModuleAddress, Buffer.from([]))
    return {
      authenticator: this.authenticator,
      secretkey: devKey,
    }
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
  // assert(options.wallet, "Wallet not provided")
  // assert(options.deployer, "Deployer not provided")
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
