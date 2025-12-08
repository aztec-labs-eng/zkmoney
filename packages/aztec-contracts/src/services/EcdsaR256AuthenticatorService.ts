import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/foundation/fields"
import { BaseAccount } from "@aztec/aztec.js/account"
import { SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { assert } from "ts-essentials"
import {
  IEcdsaR256AuthenticatorServiceStorage,
  ISecureKeysAPI,
  ObsidionAuthenticatorService,
  EcdsaR256PublicKeyData,
} from "./interfaces.js"
import {
  EcdsaRAuthenticator,
  ObsidionAuthenticatorInterface,
} from "../obsidion/authenticators/index.js"
import { ContractService, DEFAULT_CONTRACTS } from "./index.js"
import { EcdsaR256ModuleContract } from "../artifacts/EcdsaR256Module.js"
import { ObsidionWallet } from "../obsidion/index.js"

const DEFAULT_KEY_ALIAS = "obsidion_p256_keyy"

let deploymentInProgress: Promise<AztecAddress | undefined> | null = null
let contractRegistrationInProgress = false

export class EcdsaR256AuthenticatorService implements ObsidionAuthenticatorService {
  private contractService: ContractService = ContractService.getInstance()
  private wallet: ObsidionWallet | undefined
  private deployer: BaseAccount | undefined
  private ecdsaR256ModuleAddress: AztecAddress | undefined
  private authenticator: EcdsaRAuthenticator | undefined
  private storage: IEcdsaR256AuthenticatorServiceStorage
  private secureKeysAPI: ISecureKeysAPI
  private keyAlias: string

  constructor(
    storage: IEcdsaR256AuthenticatorServiceStorage,
    secureKeysAPI: ISecureKeysAPI,
    options: {
      wallet?: ObsidionWallet
      deployer?: BaseAccount
      keyAlias?: string
    },
  ) {
    this.storage = storage
    this.secureKeysAPI = secureKeysAPI
    this.wallet = options.wallet
    this.deployer = options.deployer
    this.keyAlias = options.keyAlias ?? DEFAULT_KEY_ALIAS

    // Try to get ContractService singleton instance
    try {
      if (!contractRegistrationInProgress) {
        contractRegistrationInProgress = true
        this.contractService
          .registerContractWithName(DEFAULT_CONTRACTS.ecdsaR256Module)
          .catch((error) => {
            console.error("Failed to register contracts during initialization:", error)
          })
      }
    } catch (error) {
      console.log("ContractService not yet initialized, will try to fetch later if needed")
    }
  }

  public async getModuleAddress(): Promise<AztecAddress | undefined> {
    if (this.ecdsaR256ModuleAddress) {
      return this.ecdsaR256ModuleAddress
    }

    const storedAddress = await this.contractService.getContractAddress(
      DEFAULT_CONTRACTS.ecdsaR256Module,
    )
    if (storedAddress) {
      this.ecdsaR256ModuleAddress = storedAddress
      return storedAddress
    }

    if (deploymentInProgress) {
      console.log("EcdsaR256Module deployment already in progress, waiting...")
      return deploymentInProgress
    }

    // Start deployment and store the promise globally
    deploymentInProgress = this.deployModule()

    try {
      const moduleAddress = await deploymentInProgress
      if (!moduleAddress) return undefined

      this.ecdsaR256ModuleAddress = moduleAddress
      await this.contractService.setContractAddress(
        DEFAULT_CONTRACTS.ecdsaR256Module,
        moduleAddress,
      )

      return moduleAddress
    } finally {
      // Clear the global deployment promise when done
      deploymentInProgress = null
    }
  }

  private async deployModule(options?: SendInteractionOptions): Promise<AztecAddress | undefined> {
    console.debug("deployEcdsaR256Module...")

    if (!this.deployer) {
      throw new Error("Deployer not initialized")
    }

    if (!this.wallet) {
      throw new Error("Wallet not initialized")
    }

    try {
      const artifact = await this.contractService.getArtifactForContract(
        DEFAULT_CONTRACTS.ecdsaR256Module,
      )
      options =
        options ?? (await this.wallet.getDefaultPaymentOptions(this.deployer.getAddress(), true))
      const ecdsaR256ModuleAddress = (
        await EcdsaR256ModuleContract.deploy(this.wallet, artifact).send(options).wait()
      ).contract.address

      return ecdsaR256ModuleAddress
    } catch (error) {
      console.error("Error deploying EcdsaR256 module: ", error)
    }
  }

  public async getAuthenticator(): Promise<EcdsaRAuthenticator | undefined> {
    if (this.authenticator) {
      return this.authenticator
    }

    const publicKey = await this.storage.getEcdsaR256KeyForCurrentAccount()
    if (!publicKey) {
      console.log("No EcdsaR256 key found for current account")
      return undefined
    }

    const moduleAddress = await this.getModuleAddress()
    assert(moduleAddress, "No EcdsaR256 module address found")

    this.authenticator = new EcdsaRAuthenticator(
      moduleAddress,
      publicKey,
      this.secureKeysAPI,
      this.keyAlias,
    )

    return this.authenticator
  }

  public clearAuthenticator() {
    this.authenticator = undefined
  }

  public async getSecretKey(): Promise<Fr | undefined> {
    console.log("[EcdsaR256Service] ➡️ getSecretKey() called")
    // Master Secret Key (MSK) is stored in the secure enclave-backed Keychain
    // and accessed via the secureKeysAPI (Face ID / Touch ID gated).
    const exists = await this.secureKeysAPI.masterSecretExists()
    console.log("[EcdsaR256Service] ➡️ masterSecretExists:", exists)
    if (!exists) {
      return undefined
    }

    const hex = await this.secureKeysAPI.loadMasterSecret()
    console.log("[EcdsaR256Service] ➡️ loaded master secret:", hex)
    return Fr.fromString(hex)
  }

  /**
   * Create a new authenticator by generating a key pair in Secure Enclave
   * @param _secretKey - Unused for EcdsaR256 (signing key is in Secure Enclave)
   * @param _accountName - Account name for display purposes
   */
  public async createAuthenticator(
    secretKey: string,
    _accountName: string,
    updateStatus?: (status: string) => void,
  ): Promise<ObsidionAuthenticatorInterface | undefined> {
    console.log("[EcdsaR256Service] ➡️ createAuthenticator() called")
    console.log("[EcdsaR256Service] keyAlias:", this.keyAlias)
    console.log(
      "[EcdsaR256Service] secureKeysAPI:",
      this.secureKeysAPI ? "available" : "NOT available",
    )

    try {
      console.log("[EcdsaR256Service] Getting module address...")
      const moduleAddress = await this.getModuleAddress()
      console.log("[EcdsaR256Service] Module address:", moduleAddress?.toString())
      assert(moduleAddress, "No EcdsaR256 module address found")

      // 1) Store the master secret key (MSK) in the Keychain (Face ID / Touch ID gated)
      if (!(await this.secureKeysAPI.masterSecretExists())) {
        console.log("[EcdsaR256Service] Storing master secret key in Keychain...")
        updateStatus?.("Securing your master key...")
        await this.secureKeysAPI.storeMasterSecret(secretKey)
        console.log("[EcdsaR256Service] ✅ Master secret key stored")
      } else {
        console.log("[EcdsaR256Service] Master secret key already exists, reusing")
      }

      // 2) Create signing key pair in Secure Enclave (prompts for biometric auth)
      updateStatus?.("Creating signing key...")
      console.log("[EcdsaR256Service] Calling secureKeysAPI.createKeyPair()...")
      const publicKey = await this.secureKeysAPI.createKeyPair(this.keyAlias)
      console.log("[EcdsaR256Service] ✅ createKeyPair returned")
      console.log(
        "[EcdsaR256Service] Created EcdsaR256 key pair, publicKeyX:",
        publicKey.publicKeyX.slice(0, 16) + "...",
      )

      console.log("[EcdsaR256Service] Creating EcdsaRAuthenticator...")
      this.authenticator = new EcdsaRAuthenticator(
        moduleAddress,
        publicKey,
        this.secureKeysAPI,
        this.keyAlias,
      )
      console.log("[EcdsaR256Service] ✅ EcdsaRAuthenticator created")

      return this.authenticator
    } catch (error) {
      console.error("[EcdsaR256Service] ❌ createAuthenticator failed:", error)
      if (error instanceof Error) {
        console.error("[EcdsaR256Service] Error name:", error.name)
        console.error("[EcdsaR256Service] Error message:", error.message)
        console.error("[EcdsaR256Service] Error stack:", error.stack)
      }
      throw error
    }
  }

  /**
   * Recover an existing authenticator from Secure Enclave
   */
  public async recoverAuthenticator(): Promise<
    { authenticator: ObsidionAuthenticatorInterface; secretkey?: string } | undefined
  > {
    const moduleAddress = await this.getModuleAddress()
    assert(moduleAddress, "No EcdsaR256 module address found")

    // Check if key exists in Secure Enclave
    const hasKey = await this.secureKeysAPI.hasKey(this.keyAlias)
    if (!hasKey) {
      console.log("No key found in Secure Enclave for alias:", this.keyAlias)
      return undefined
    }

    // Fetch public key from Secure Enclave
    const publicKey = await this.secureKeysAPI.fetchPublicKey(this.keyAlias)

    // Store public key
    await this.storage.setEcdsaR256KeyForCurrentAccount(publicKey)

    this.authenticator = new EcdsaRAuthenticator(
      moduleAddress,
      publicKey,
      this.secureKeysAPI,
      this.keyAlias,
    )

    return {
      authenticator: this.authenticator,
      // No secret key for Secure Enclave - private key never leaves hardware
    }
  }
}

/**
 * In-memory storage implementation for Node.js environments (testing)
 */
export class EcdsaR256AuthenticatorServiceStorageNode
  implements IEcdsaR256AuthenticatorServiceStorage
{
  private publicKey: EcdsaR256PublicKeyData | undefined

  async getEcdsaR256KeyForCurrentAccount(): Promise<EcdsaR256PublicKeyData | undefined> {
    return this.publicKey
  }

  async setEcdsaR256KeyForCurrentAccount(key: EcdsaR256PublicKeyData): Promise<void> {
    this.publicKey = key
  }
}

/**
 * Factory function to create EcdsaR256AuthenticatorService
 */
export const createEcdsaR256AuthenticatorService = (options: {
  storage: IEcdsaR256AuthenticatorServiceStorage
  secureKeysAPI: ISecureKeysAPI
  wallet?: ObsidionWallet
  deployer?: BaseAccount
  keyAlias?: string
}) => {
  return new EcdsaR256AuthenticatorService(options.storage, options.secureKeysAPI, {
    wallet: options.wallet,
    deployer: options.deployer,
    keyAlias: options.keyAlias,
  })
}
