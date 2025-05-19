import { AztecAddress, Fr, AccountWallet } from "@aztec/aztec.js"
import { assert } from "ts-essentials"
import { IDevModeAuthenticatorServiceStorage, KernelAuthenticatorService } from "./interfaces.js"
import { DevAuthenticator, KernelAuthenticatorInterface } from "../kernel/authenticators/index.js"
import { ContractService } from "./ContractService.js"
import { DevModuleContract } from "../artifacts/DevModule.js"
import { FeePaymentService } from "./FeePaymentService.js"

let deploymentInProgress: Promise<AztecAddress | undefined> | null = null

export class DevModeAuthenticatorService implements KernelAuthenticatorService {
  private deployer: AccountWallet
  private devModuleAddress: AztecAddress | undefined
  private authenticator: DevAuthenticator | undefined
  private contractService: ContractService | undefined
  private storage: IDevModeAuthenticatorServiceStorage
  private feeService: FeePaymentService

  constructor(
    deployer: AccountWallet,
    storage: IDevModeAuthenticatorServiceStorage,
    feeService: FeePaymentService,
  ) {
    this.deployer = deployer
    this.storage = storage
    this.feeService = feeService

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

  // TODO: think deployment shouldn't be part of this
  // in sandbox, it should be deployed in initialization phrase like other contracts.
  // otherwise, there might be a case where this service tries to deploy new dev module on testnet.
  public async getModuleAddress(): Promise<AztecAddress | undefined> {
    if (this.devModuleAddress) {
      return this.devModuleAddress
    }

    // const storedAddress = this.storage.getDevModuleAddress()
    if (this.contractService) {
      const storedAddress = await this.contractService.getContractAddress("devModule")
      if (storedAddress) {
        this.devModuleAddress = storedAddress
        return storedAddress
      }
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
      return moduleAddress
    } finally {
      // Clear the global deployment promise when done
      deploymentInProgress = null
    }
  }

  private async deployModule(): Promise<AztecAddress | undefined> {
    console.debug("deployDevModule...")

    if (!deploymentInProgress) {
      return undefined
    }

    try {
      if (!this.contractService) {
        throw new Error("ContractService not initialized")
      }
      const artifact = await this.contractService.getArtifactForContract("devModule")
      const options = await this.feeService.getPaymentOptions(true)
      const devModuleAddress = (
        await DevModuleContract.deploy(this.deployer, artifact).send(options).wait()
      ).contract.address

      this.devModuleAddress = devModuleAddress // store in memory
      // this.storage.setDevModuleAddress(devModuleAddress)

      return devModuleAddress
    } catch (error) {
      console.error("Error deploying dev module: ", error)
    }
  }

  public async getAuthenticator(): Promise<DevAuthenticator | undefined> {
    console.log("getDevAuthenticator...: ")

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
    console.log("getSecretKey...")
    const devKey = this.storage.getDevKeyForCurrentAccount()
    console.log("devKey: ", devKey)
    if (!devKey) return
    return Fr.fromString(devKey)
  }

  // only used in create flow
  public async createAuthenticator(
    addressIndex: string,
    secretKey: string,
  ): Promise<KernelAuthenticatorInterface | undefined> {
    const devModuleAddress = await this.getModuleAddress()
    assert(devModuleAddress, "No dev module address found")

    this.authenticator = new DevAuthenticator(devModuleAddress, Buffer.from([]))
    return this.authenticator
  }

  /// only used in import flow
  public async recoverAuthenticator(): Promise<
    { authenticator: KernelAuthenticatorInterface; secretkey?: string } | undefined
  > {
    const devModuleAddress = await this.getModuleAddress()
    assert(devModuleAddress, "No dev module address found")

    const devKey = this.storage.getDevKeyForCurrentAccount()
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

  getDevKeyForCurrentAccount(): string | undefined {
    return this.devKey
  }

  setDevKeyForCurrentAccount(key: string) {
    this.devKey = key
  }
}

export class DevModeAuthenticatorServiceStorageBrowser
  implements IDevModeAuthenticatorServiceStorage
{
  private devModuleAddress: AztecAddress | undefined

  getDevModuleAddress(): AztecAddress | undefined {
    return this.devModuleAddress
  }

  setDevModuleAddress(address: AztecAddress): void {
    this.devModuleAddress = address
  }

  getDevKeyForCurrentAccount(): string | undefined {
    return undefined
  }

  setDevKeyForCurrentAccount(key: string) {
    throw new Error("Not implemented")
  }
}

export const createDevModeAuthenticatorService = (
  deployer: AccountWallet,
  feeService: FeePaymentService,
  browserStorage?: DevModeAuthenticatorServiceStorageBrowser,
) => {
  const hasWindow = typeof window !== "undefined"
  if (hasWindow && browserStorage) {
    return new DevModeAuthenticatorService(deployer, browserStorage, feeService)
  } else if (hasWindow && !browserStorage) {
    throw new Error("DevModeAuthenticatorServiceStorageBrowser not provided")
  } else if (!hasWindow && browserStorage) {
    throw new Error("DevModeAuthenticatorServiceStorageBrowser can't be used in node environment")
  } else {
    return new DevModeAuthenticatorService(
      deployer,
      new DevModeAuthenticatorServiceStorageNode(),
      feeService,
    )
  }
}
