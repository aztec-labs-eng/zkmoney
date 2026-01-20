import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { BaseAccount } from "@aztec/aztec.js/account"
import { assert } from "ts-essentials"
import { ExecutionPayload } from "@aztec/stdlib/tx"
import { ObsidionAuthenticatorService } from "./interfaces.js"
import {
  EcdsaKAuthenticator,
  ObsidionAuthenticatorInterface,
} from "../../obsidion/authenticators/index.js"
import { DEFAULT_CONTRACTS } from "../contractService/index.js"
import { EcdsaK256ModuleContract } from "../../artifacts/EcdsaK256Module.js"
import { ObsidionWallet } from "../../obsidion/index.js"
import { DeployOptions } from "@aztec/aztec.js/contracts"
import { ServiceContractBase } from "../ServiceBase.js"

/**
 * Storage interface for EcdsaK256 authenticator service
 */
export interface IEcdsaK256AuthenticatorServiceStorage {
  getEcdsaK256KeyForCurrentAccount(): Promise<Buffer | undefined>
  setEcdsaK256KeyForCurrentAccount(key: Buffer | undefined): Promise<void>
}

export class EcdsaK256AuthenticatorService
  extends ServiceContractBase
  implements ObsidionAuthenticatorService
{
  private deployer: BaseAccount
  private authenticator: EcdsaKAuthenticator | undefined
  private storage: IEcdsaK256AuthenticatorServiceStorage

  constructor(
    wallet: ObsidionWallet,
    deployer: BaseAccount,
    storage: IEcdsaK256AuthenticatorServiceStorage,
  ) {
    super(DEFAULT_CONTRACTS.ecdsaK256Module, wallet)
    this.deployer = deployer
    this.storage = storage
  }

  private async getModuleContract(address?: AztecAddress): Promise<EcdsaK256ModuleContract> {
    return (await this.getContract(address)) as EcdsaK256ModuleContract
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
    return (await this.deployContract(this.deployer, [], options)) as
      | EcdsaK256ModuleContract
      | undefined
  }

  public async getAuthenticator(): Promise<EcdsaKAuthenticator | undefined> {
    if (this.authenticator) {
      return this.authenticator
    }

    try {
      const contractAddress = await this.getContractAddress()
      const authKey = await this.storage.getEcdsaK256KeyForCurrentAccount()
      if (!authKey) {
        return undefined
      }

      this.authenticator = new EcdsaKAuthenticator(contractAddress, authKey)
      return this.authenticator
    } catch {
      return undefined
    }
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
    secretKey: string,
    address: string,
    updateStatus?: (status: string) => void,
  ): Promise<ObsidionAuthenticatorInterface | undefined> {
    const contractAddress = await this.getContractAddress()

    // Always generate fresh key for create flow
    const authKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()

    this.authenticator = new EcdsaKAuthenticator(contractAddress, authKey)
    await this.storage.setEcdsaK256KeyForCurrentAccount(authKey)
    return this.authenticator
  }

  // Only used in import flow
  public async recoverAuthenticator(): Promise<
    { authenticator: ObsidionAuthenticatorInterface; secretkey?: string } | undefined
  > {
    const contractAddress = await this.getContractAddress()

    const authKey = await this.storage.getEcdsaK256KeyForCurrentAccount()
    if (!authKey) {
      return undefined
    }

    this.authenticator = new EcdsaKAuthenticator(contractAddress, authKey)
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
    try {
      const contract = await this.getModuleContract(authenticatorAddress)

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

    try {
      const contract = await this.getModuleContract(authenticatorAddress)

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

  // NOTE: isUninstalled has been removed.
  // Uninstalling (revoking) keys is not supported due to the "devil's proof" problem.
  // See private-state-security-analysis.md for details.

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
    const contract = await this.getModuleContract(authenticatorAddress)

    // Convert pubkey bytes to Fr arrays
    const xArray = Array.from(pubkeyX).map((b) => BigInt(b))
    const yArray = Array.from(pubkeyY).map((b) => BigInt(b))

    return contract.methods.install(xArray, yArray, pubkeyIndex).request()
  }

  // NOTE: getUninstallCall has been removed.
  // Uninstalling (revoking) keys is not supported due to the "devil's proof" problem.
  // See private-state-security-analysis.md for details.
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
