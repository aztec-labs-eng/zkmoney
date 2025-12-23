import { hexToBytes } from "viem"
import { assert } from "ts-essentials"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/foundation/fields"
import { DeployOptions } from "@aztec/aztec.js/contracts"
import { ExecutionPayload } from "@aztec/entrypoints/payload"
import {
  ObsidionAuthenticatorService,
  IWebAuthnAuthenticatorServiceStorage,
  ISecureKeysMSKAPI,
} from "./interfaces.js"
import {
  MobileWebAuthnAuthenticator,
  ObsidionAuthenticatorInterface,
} from "../obsidion/authenticators/index.js"
import { WebauthnModuleContract } from "../artifacts/WebauthnModule.js"
import { ContractService, DEFAULT_CONTRACTS } from "./index.js"
import { BaseAccount } from "@aztec/aztec.js/account"
import { ObsidionWallet } from "../obsidion/index.js"
import { IWebAuthnAPI } from "./WebAuthnAuthenticatorService.js"

let deploymentInProgress: Promise<WebauthnModuleContract | undefined> | null = null
let contractRegistrationInProgress = false

/**
 * MobilePasskeyAuthenticatorService - Passkey-based authenticator for mobile (iOS)
 *
 * This service combines:
 * - **Passkeys** (via react-native-passkey) for signing and public key management
 * - **MSK (Master Secret Key)** stored in iOS Keychain via SecureKeys for the Aztec secret key
 *
 * Unlike WebAuthnAuthenticatorService (browser), this service:
 * - Does NOT store the secret key in the passkey's userHandle
 * - Always reads the secret key from the iOS Keychain via secureKeysAPI.loadMasterSecret()
 * - Uses AUTH_TYPE.WEB_AUTHN and WebAuthnAuthenticator under the hood
 */
export class MobilePasskeyAuthenticatorService implements ObsidionAuthenticatorService {
  private contractService: ContractService = ContractService.getInstance()
  private webauthnModuleAddress: AztecAddress | undefined
  private authenticator: MobileWebAuthnAuthenticator | undefined
  private storage: IWebAuthnAuthenticatorServiceStorage
  private wallet: ObsidionWallet | undefined
  private deployer: BaseAccount | undefined
  private webauthnAPI: IWebAuthnAPI
  private secureKeysAPI: ISecureKeysMSKAPI

  constructor(
    storage: IWebAuthnAuthenticatorServiceStorage,
    webauthnAPI: IWebAuthnAPI,
    secureKeysAPI: ISecureKeysMSKAPI,
    options: {
      wallet?: ObsidionWallet
      deployer?: BaseAccount
    },
  ) {
    this.storage = storage
    this.webauthnAPI = webauthnAPI
    this.secureKeysAPI = secureKeysAPI

    this.wallet = options.wallet
    this.deployer = options.deployer

    // Try to get ContractService singleton instance
    try {
      if (!contractRegistrationInProgress) {
        contractRegistrationInProgress = true
        this.contractService
          .registerContractWithName(DEFAULT_CONTRACTS.webauthnModule)
          .catch((error: any) => {
            console.error(
              "[MobilePasskey] Failed to register contracts during initialization:",
              error,
            )
          })
      }
    } catch (error) {
      console.log(
        "[MobilePasskey] ContractService not yet initialized, will try to fetch later if needed",
      )
    }
  }

  /**
   * Deploy a new WebAuthn module contract.
   * Returns the deployed contract instance.
   * Handles deduplication of concurrent deployments.
   * Updates the internal module address and stores it in ContractService.
   *
   * @param options - Optional deploy options (from, skipInstancePublication, etc.)
   * @returns The deployed contract
   */
  public async deployModule(options?: DeployOptions): Promise<WebauthnModuleContract | undefined> {
    // If deployment already in progress, wait for it
    if (deploymentInProgress) {
      console.log("[MobilePasskey] WebAuthn module deployment already in progress, waiting...")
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
  ): Promise<WebauthnModuleContract | undefined> {
    console.debug("[MobilePasskey] deployWebAuthnModule...")

    if (!this.deployer) {
      throw new Error("Deployer not initialized")
    }

    if (!this.wallet) {
      throw new Error("Wallet not initialized")
    }

    try {
      const artifact = await this.contractService.getArtifactForContract(
        DEFAULT_CONTRACTS.webauthnModule,
      )
      const defaultOptions = options
        ? options
        : await this.wallet.getDefaultPaymentOptions(this.deployer.getAddress(), true)
      const contract = (
        await WebauthnModuleContract.deploy(this.wallet, artifact).send(defaultOptions).wait()
      ).contract

      // Update internal address and store in ContractService
      this.webauthnModuleAddress = contract.address
      await this.contractService.setContractAddress(
        DEFAULT_CONTRACTS.webauthnModule,
        contract.address,
      )

      return contract
    } catch (error) {
      console.error("[MobilePasskey] Error deploying webauthn module: ", error)
    }
  }

  public async getAuthenticator(): Promise<MobileWebAuthnAuthenticator | undefined> {
    if (this.authenticator) {
      return this.authenticator
    }

    if (!this.webauthnModuleAddress) {
      return undefined
    }

    const webauthnCredential = await this.storage.getWebAuthnCredentialForCurrentAccount()
    if (!webauthnCredential) {
      console.log("[MobilePasskey] No webauthn data found for current account")
      return undefined
    }

    // Create sign function that uses the webauthnAPI
    const signFunction = this.createSignFunction()

    this.authenticator = new MobileWebAuthnAuthenticator(
      this.webauthnModuleAddress,
      webauthnCredential.credentialId,
      Buffer.from(webauthnCredential.pubkey, "hex"),
      signFunction,
    )

    return this.authenticator
  }

  /**
   * Create a signing function that wraps webauthnAPI.sign()
   */
  private createSignFunction() {
    return async (challenge: string, credentialId?: string) => {
      assert(this.webauthnAPI.sign, "webauthnAPI.sign is not implemented")
      return this.webauthnAPI.sign(challenge, credentialId)
    }
  }

  public clearAuthenticator() {
    this.authenticator = undefined
  }

  /**
   * Get the secret key from the iOS Keychain (MSK).
   *
   * Unlike WebAuthnAuthenticatorService (browser), this always reads from the
   * MSK stored in iOS Keychain via secureKeysAPI, not from the passkey's userHandle.
   */
  public async getSecretKey(): Promise<Fr | undefined> {
    console.log("[MobilePasskey] ➡️ getSecretKey() called")

    try {
      const hex = await this.secureKeysAPI.loadMasterSecret()
      if (!hex) {
        console.log("[MobilePasskey] ➡️ no master secret found")
        return undefined
      }

      console.log("[MobilePasskey] ➡️ loaded master secret successfully")
      return Fr.fromString(hex)
    } catch (error) {
      console.error("[MobilePasskey] ❌ getSecretKey failed:", error)
      return undefined
    }
  }

  /**
   * Create a new authenticator using a passkey.
   *
   * 1. Stores the secretKey as MSK in iOS Keychain (if not already present)
   * 2. Creates a passkey credential via react-native-passkey
   * 3. Returns a WebAuthnAuthenticator instance
   */
  public async createAuthenticator(
    secretKey: string,
    address: string,
    updateStatus?: (status: string) => void,
  ): Promise<ObsidionAuthenticatorInterface | undefined> {
    console.log("[MobilePasskey] ➡️ createAuthenticator() called")

    assert(
      this.webauthnModuleAddress,
      "No WebAuthn module address found. Call deployModule() first.",
    )

    try {
      // 1. Store the MSK in the iOS Keychain if it doesn't exist
      const mskExists = await this.secureKeysAPI.masterSecretExists()
      if (!mskExists) {
        console.log("[MobilePasskey] Storing master secret key in Keychain...")
        updateStatus?.("Securing your master key...")
        await this.secureKeysAPI.storeMasterSecret(secretKey)
        console.log("[MobilePasskey] ✅ Master secret key stored")
      } else {
        console.log("[MobilePasskey] Master secret key already exists, reusing")
      }

      // 2. Create the passkey credential
      // NOTE: The secretKey argument is passed for interface compatibility but
      // PasskeyAPIMobile will NOT embed it in the passkey. MSK is stored separately.
      updateStatus?.("Creating passkey...")
      console.log("[MobilePasskey] Creating passkey credential...")
      const webauthnCredential = await this.webauthnAPI.createNewWebauthnCredential(
        secretKey,
        address,
      )

      if (!webauthnCredential || webauthnCredential.userId === "") {
        console.error("[MobilePasskey] ❌ Failed to create passkey credential")
        return undefined
      }

      console.log("[MobilePasskey] ✅ Passkey credential created")
      console.log("[MobilePasskey] credentialId:", webauthnCredential.credentialId)

      // 3. Create and cache the authenticator with sign function
      const signFunction = this.createSignFunction()
      this.authenticator = new MobileWebAuthnAuthenticator(
        this.webauthnModuleAddress,
        webauthnCredential.credentialId,
        webauthnCredential.pubkey,
        signFunction,
      )

      console.log("[MobilePasskey] ✅ MobileWebAuthnAuthenticator created")
      return this.authenticator
    } catch (error) {
      console.error("[MobilePasskey] ❌ createAuthenticator failed:", error)
      if (error instanceof Error) {
        console.error("[MobilePasskey] Error name:", error.name)
        console.error("[MobilePasskey] Error message:", error.message)
        console.error("[MobilePasskey] Error stack:", error.stack)
      }
      throw error
    }
  }

  /**
   * Recover an existing authenticator from a passkey.
   *
   * Uses the passkey's assertion flow to rediscover the credential and public key.
   * The secret key is NOT returned here; it's managed separately via MSK in getSecretKey().
   */
  public async recoverAuthenticator(): Promise<
    { authenticator: ObsidionAuthenticatorInterface; secretkey?: string } | undefined
  > {
    console.log("[MobilePasskey] ➡️ recoverAuthenticator() called")

    assert(
      this.webauthnModuleAddress,
      "No WebAuthn module address found. Call deployModule() first.",
    )

    try {
      const credential = await this.webauthnAPI.recoverWebauthnCredential()

      assert(credential.publicKey, "No pubkey found in recovered credential")

      const signFunction = this.createSignFunction()
      this.authenticator = new MobileWebAuthnAuthenticator(
        this.webauthnModuleAddress,
        credential.id,
        Buffer.from(hexToBytes(credential.publicKey as `0x${string}`)),
        signFunction,
      )

      console.log("[MobilePasskey] ✅ MobileWebAuthnAuthenticator recovered")
      console.log("[MobilePasskey] credentialId:", credential.id)

      // NOTE: We do NOT return secretkey here. On mobile, the secret key is
      // managed separately via MSK in the iOS Keychain.
      return {
        authenticator: this.authenticator,
        // secretkey is intentionally omitted - MSK is accessed via getSecretKey()
      }
    } catch (error) {
      console.error("[MobilePasskey] ❌ recoverAuthenticator failed:", error)
      throw error
    }
  }

  // ========================
  // Contract Query Methods
  // ========================

  /**
   * Get the next available pubkey index from the authenticator module.
   * Scans indices 1-30 and returns the first uninitialized slot.
   *
   * @param accountAddress - The account address for which to get the pubkey index
   * @param authenticatorAddress - Optional: defaults to service's current module address
   * @returns The next available pubkey index (>= 1)
   */
  public async getLatestPubkeyIndex(
    accountAddress: AztecAddress,
    authenticatorAddress?: AztecAddress,
  ): Promise<Fr> {
    const targetAddress = authenticatorAddress ?? this.webauthnModuleAddress
    if (!targetAddress) {
      throw new Error(
        "No module address available. Call deployModule() first or provide an address.",
      )
    }

    if (!this.wallet) {
      throw new Error("Wallet not initialized")
    }

    try {
      const artifact = await this.contractService.getArtifactForContract(
        DEFAULT_CONTRACTS.webauthnModule,
      )
      const contract = await WebauthnModuleContract.at(targetAddress, artifact, this.wallet)

      const result = await contract.methods.get_latest_pubkey_index(accountAddress).simulate({
        from: accountAddress,
      })

      return new Fr(result)
    } catch (error) {
      console.error("[MobilePasskey] Error getting latest pubkey index:", error)
      // Default to 1 if query fails
      return new Fr(1)
    }
  }

  /**
   * Find the index of a specific pubkey in the authenticator module.
   * Returns undefined if the pubkey is not installed.
   *
   * @param accountAddress - The account address for which to find the pubkey
   * @param pubkeyX - X coordinate of the pubkey (32 bytes)
   * @param pubkeyY - Y coordinate of the pubkey (32 bytes)
   * @param authenticatorAddress - Optional: defaults to service's current module address
   * @returns The pubkey index if found, undefined if not installed
   */
  public async getPubkeyIndex(
    accountAddress: AztecAddress,
    pubkeyX: Buffer,
    pubkeyY: Buffer,
    authenticatorAddress?: AztecAddress,
  ): Promise<Fr | undefined> {
    const targetAddress = authenticatorAddress ?? this.webauthnModuleAddress
    if (!targetAddress) {
      throw new Error(
        "No module address available. Call deployModule() first or provide an address.",
      )
    }

    if (!this.wallet) {
      throw new Error("Wallet not initialized")
    }

    try {
      const artifact = await this.contractService.getArtifactForContract(
        DEFAULT_CONTRACTS.webauthnModule,
      )
      const contract = await WebauthnModuleContract.at(targetAddress, artifact, this.wallet)

      // Convert pubkey bytes to bigint arrays
      const xArray = Array.from(pubkeyX).map((b) => BigInt(b))
      const yArray = Array.from(pubkeyY).map((b) => BigInt(b))

      const result = await contract.methods
        .get_pubkey_index(accountAddress, xArray, yArray)
        .simulate({
          from: accountAddress,
        })

      const resultFr = new Fr(result)
      // Returns 0 if not found (0 is reserved for lazy, so 0 = not installed)
      if (resultFr.isZero()) {
        return undefined
      }

      return resultFr
    } catch (error) {
      console.error("[MobilePasskey] Error getting pubkey index:", error)
      return undefined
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
   * @param authenticatorAddress - Optional: defaults to service's current module address
   * @returns ExecutionPayload for the install call
   */
  public async getInstallCall(
    pubkeyX: Buffer,
    pubkeyY: Buffer,
    pubkeyIndex: Fr,
    authenticatorAddress?: AztecAddress,
  ): Promise<ExecutionPayload> {
    const targetAddress = authenticatorAddress ?? this.webauthnModuleAddress
    if (!targetAddress) {
      throw new Error(
        "No module address available. Call deployModule() first or provide an address.",
      )
    }

    if (!this.wallet) {
      throw new Error("Wallet not initialized")
    }

    const artifact = await this.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.webauthnModule,
    )
    const contract = await WebauthnModuleContract.at(targetAddress, artifact, this.wallet)

    // Convert pubkey bytes to bigint arrays
    const xArray = Array.from(pubkeyX).map((b) => BigInt(b))
    const yArray = Array.from(pubkeyY).map((b) => BigInt(b))

    return contract.methods.install(xArray, yArray, pubkeyIndex).request()
  }

  /**
   * Create an uninstall call payload to uninstall a pubkey from the authenticator module.
   *
   * @param pubkeyIndex - The index of the pubkey to uninstall
   * @param authenticatorAddress - Optional: defaults to service's current module address
   * @returns ExecutionPayload for the uninstall call
   */
  public async getUninstallCall(
    pubkeyIndex: Fr,
    authenticatorAddress?: AztecAddress,
  ): Promise<ExecutionPayload> {
    const targetAddress = authenticatorAddress ?? this.webauthnModuleAddress
    if (!targetAddress) {
      throw new Error(
        "No module address available. Call deployModule() first or provide an address.",
      )
    }

    if (!this.wallet) {
      throw new Error("Wallet not initialized")
    }

    const artifact = await this.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.webauthnModule,
    )
    const contract = await WebauthnModuleContract.at(targetAddress, artifact, this.wallet)

    return contract.methods.uninstall(pubkeyIndex.toBigInt()).request()
  }
}

/**
 * Factory function to create MobilePasskeyAuthenticatorService
 */
export const createMobilePasskeyAuthenticatorService = (options: {
  storage: IWebAuthnAuthenticatorServiceStorage
  webauthnAPI: IWebAuthnAPI
  secureKeysAPI: ISecureKeysMSKAPI
  wallet?: ObsidionWallet
  deployer?: BaseAccount
}) => {
  return new MobilePasskeyAuthenticatorService(
    options.storage,
    options.webauthnAPI,
    options.secureKeysAPI,
    {
      wallet: options.wallet,
      deployer: options.deployer,
    },
  )
}
