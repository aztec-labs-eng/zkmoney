import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { BaseAccount } from "@aztec/aztec.js/account"
import { assert } from "ts-essentials"
import { ExecutionPayload } from "@aztec/stdlib/tx"
import { IDevModeAuthenticatorServiceStorage, ObsidionAuthenticatorService } from "./interfaces.js"
import {
  DevAuthenticator,
  ObsidionAuthenticatorInterface,
} from "../../obsidion/authenticators/index.js"
import { DEFAULT_CONTRACTS } from "../contractService/index.js"
import { DevModuleContract } from "../../artifacts/DevModule.js"
import { ObsidionWallet } from "../../obsidion/index.js"
import { DeployOptions } from "@aztec/aztec.js/contracts"
import { ServiceContractBase } from "../ServiceBase.js"

export class DevModeAuthenticatorService
  extends ServiceContractBase
  implements ObsidionAuthenticatorService
{
  private deployer: BaseAccount | undefined
  private authenticator: DevAuthenticator | undefined
  private storage: IDevModeAuthenticatorServiceStorage

  constructor(
    storage: IDevModeAuthenticatorServiceStorage,
    wallet: ObsidionWallet,
    deployer?: BaseAccount,
  ) {
    super(DEFAULT_CONTRACTS.devModule, wallet)
    this.storage = storage
    this.deployer = deployer
  }

  private async getModuleContract(address?: AztecAddress): Promise<DevModuleContract> {
    return (await this.getContract(address)) as DevModuleContract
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
    if (!this.deployer) {
      throw new Error("Deployer not set")
    }

    return (await this.deployContract(this.deployer, [], options)) as DevModuleContract | undefined
  }

  public async getAuthenticator(): Promise<DevAuthenticator | undefined> {
    if (this.authenticator) {
      return this.authenticator
    }

    const contractAddress = await this.getContractAddress()
    const devKey = await this.storage.getDevKeyForCurrentAccount()
    if (!devKey) return
    return new DevAuthenticator(contractAddress, Buffer.from(devKey))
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
    secretKey: string,
    address: string,
    updateStatus?: (status: string) => void,
  ): Promise<ObsidionAuthenticatorInterface | undefined> {
    const contractAddress = await this.getContractAddress()

    await this.storage.setDevKeyForCurrentAccount(secretKey)

    this.authenticator = new DevAuthenticator(contractAddress, Buffer.from(secretKey))
    return this.authenticator
  }

  /// only used in import flow
  public async recoverAuthenticator(): Promise<
    { authenticator: ObsidionAuthenticatorInterface; secretkey?: string } | undefined
  > {
    const contractAddress = await this.getContractAddress()

    const devKey = await this.storage.getDevKeyForCurrentAccount()
    assert(devKey, "No dev key found")

    this.authenticator = new DevAuthenticator(contractAddress, Buffer.from([]))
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
   * DevModule doesn't track pubkeys, so this always returns 0.
   *
   * @param accountAddress - The account address for which to get the pubkey index
   * @param authenticatorAddress - Optional: defaults to service's current module address
   * @returns The next available pubkey index (always 0 for DevModule)
   */
  public async getLatestPubkeyIndex(
    accountAddress: AztecAddress,
    authenticatorAddress?: AztecAddress,
  ): Promise<bigint> {
    // DevModule doesn't track pubkeys, always return 0
    return 0n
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
  ): Promise<bigint | undefined> {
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
    pubkeyIndex: bigint,
    authenticatorAddress?: AztecAddress,
  ): Promise<ExecutionPayload> {
    const contract = await this.getModuleContract(authenticatorAddress)

    // Convert pubkey bytes to bigint arrays
    const xArray = Array.from(pubkeyX).map((b) => BigInt(b))
    const yArray = Array.from(pubkeyY).map((b) => BigInt(b))

    return contract.methods.install(xArray, yArray, pubkeyIndex).request()
  }

  // NOTE: getUninstallCall has been removed.
  // Uninstalling (revoking) keys is not supported due to the "devil's proof" problem.
  // See private-state-security-analysis.md for details.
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

  async setDevKeyForCurrentAccount(key: string) {
    this.devKey = key
  }
}

export const createDevModeAuthenticatorService = (
  wallet: ObsidionWallet,
  deployer?: BaseAccount,
  browserStorage?: IDevModeAuthenticatorServiceStorage,
) => {
  const hasWindow = typeof window !== "undefined"
  if (hasWindow && browserStorage) {
    return new DevModeAuthenticatorService(browserStorage, wallet, deployer)
  } else if (hasWindow && !browserStorage) {
    throw new Error("DevModeAuthenticatorServiceStorageBrowser not provided")
  } else if (!hasWindow && browserStorage) {
    throw new Error("DevModeAuthenticatorServiceStorageBrowser can't be used in node environment")
  } else {
    return new DevModeAuthenticatorService(
      new DevModeAuthenticatorServiceStorageNode(),
      wallet,
      deployer,
    )
  }
}
