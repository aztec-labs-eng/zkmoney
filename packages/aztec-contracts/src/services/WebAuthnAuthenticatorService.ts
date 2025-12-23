import { hexToBytes } from "viem"
import { type SignReturnType, SignParameters } from "webauthn-p256"
import { assert } from "ts-essentials"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/foundation/fields"
import { DeployOptions } from "@aztec/aztec.js/contracts"
import { ExecutionPayload } from "@aztec/entrypoints/payload"
import { ObsidionAuthenticatorService, IWebAuthnAuthenticatorServiceStorage } from "./interfaces.js"
import {
  WebAuthnAuthenticator,
  ObsidionAuthenticatorInterface,
} from "../obsidion/authenticators/index.js"
import { WebauthnModuleContract } from "../artifacts/WebauthnModule.js"
import { ContractService, DEFAULT_CONTRACTS } from "./index.js"
import { BaseAccount } from "@aztec/aztec.js/account"
import { ObsidionWallet } from "../obsidion/index.js"

let webAuthnLoginInProgress = false
let deploymentInProgress: Promise<WebauthnModuleContract | undefined> | null = null
let contractRegistrationInProgress = false

export class WebAuthnAuthenticatorService implements ObsidionAuthenticatorService {
  private contractService: ContractService = ContractService.getInstance()
  private webauthnModuleAddress: AztecAddress | undefined
  private authenticator: WebAuthnAuthenticator | undefined
  private storage: IWebAuthnAuthenticatorServiceStorage
  private wallet: ObsidionWallet | undefined
  private deployer: BaseAccount | undefined
  private webauthnAPI: IWebAuthnAPI
  private eventHandler: IEventHandler

  constructor(
    storage: IWebAuthnAuthenticatorServiceStorage,
    webauthnAPI: IWebAuthnAPI,
    eventHandler: IEventHandler,
    options: {
      wallet?: ObsidionWallet
      deployer?: BaseAccount
      userWallet?: BaseAccount
    },
  ) {
    this.storage = storage
    this.webauthnAPI = webauthnAPI
    this.eventHandler = eventHandler

    this.wallet = options.wallet
    this.deployer = options.deployer

    // Try to get ContractService singleton instance
    try {
      if (!contractRegistrationInProgress) {
        contractRegistrationInProgress = true
        this.contractService
          .registerContractWithName(DEFAULT_CONTRACTS.webauthnModule)
          .catch((error: any) => {
            console.error("Failed to register contracts during initialization:", error)
          })
      }
    } catch (error) {
      console.log("ContractService not yet initialized, will try to fetch later if needed")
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
      console.log("WebAuthn module deployment already in progress, waiting...")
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
    console.debug("deployWebAuthnModule...")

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
      console.error("Error deploying webauthn module: ", error)
    }
  }

  public async getAuthenticator(): Promise<WebAuthnAuthenticator | undefined> {
    if (this.authenticator) {
      return this.authenticator
    }

    if (!this.webauthnModuleAddress) {
      return undefined
    }

    const webauthnCredential = await this.storage.getWebAuthnCredentialForCurrentAccount()
    if (!webauthnCredential) {
      return undefined
    }

    return new WebAuthnAuthenticator(
      this.webauthnModuleAddress,
      webauthnCredential.credentialId,
      Buffer.from(webauthnCredential.pubkey, "hex"),
    )
  }

  public clearAuthenticator() {
    this.authenticator = undefined
  }

  public async getSecretKey(): Promise<Fr | undefined> {
    const webauthnCredential = await this.storage.getWebAuthnCredentialForCurrentAccount()
    assert(webauthnCredential, "No webauthn data found for current account")

    let secretKeyString
    if (this.storage.getIsSecretKeyStoredToLocalStorage()) {
      secretKeyString = await this.storage.getSecretKeyForWebAuthn(webauthnCredential.credentialId)
    } else {
      // Check if WebAuthn is already in progress
      if (webAuthnLoginInProgress) {
        return undefined
      }

      try {
        webAuthnLoginInProgress = true

        // // Dispatch event to show the modal
        // window.dispatchEvent(new CustomEvent("webauthn:showModal", { detail: true }))
        this.eventHandler.showModal(true)

        // Call the guessPublicKeys method
        secretKeyString = (await this.webauthnAPI.guessPublicKeys(webauthnCredential.credentialId))
          .userHandle
      } catch (error) {
        console.error("WebAuthn operation failed:", error)
        return undefined
      } finally {
        // Clean up: hide the modal and reset the flag
        // window.dispatchEvent(new CustomEvent("webauthn:showModal", { detail: false }))
        this.eventHandler.showModal(false)
        webAuthnLoginInProgress = false
      }
    }

    if (!secretKeyString) {
      throw new Error("No secret key found for current account")
    }

    return Fr.fromString(secretKeyString)
  }

  // only used in create flow
  public async createAuthenticator(
    secretKey: string,
    address: string,
    _updateStatus?: (status: string) => void,
  ): Promise<ObsidionAuthenticatorInterface | undefined> {
    assert(
      this.webauthnModuleAddress,
      "No WebAuthn module address found. Call deployModule() first.",
    )

    // Create new WebAuthn account
    const webauthnCredential = await this.webauthnAPI.createNewWebauthnCredential(
      secretKey,
      address,
    )

    if (webauthnCredential.userId === "") return

    if (this.storage.getIsSecretKeyStoredToLocalStorage()) {
      this.storage.setSecretKeyForWebAuthn(webauthnCredential.credentialId, secretKey)
    }

    this.authenticator = new WebAuthnAuthenticator(
      this.webauthnModuleAddress,
      webauthnCredential.credentialId,
      webauthnCredential.pubkey,
    )

    return this.authenticator
  }

  /// only used in import flow
  public async recoverAuthenticator(): Promise<
    { authenticator: ObsidionAuthenticatorInterface; secretkey?: string } | undefined
  > {
    assert(
      this.webauthnModuleAddress,
      "No WebAuthn module address found. Call deployModule() first.",
    )

    const credential = await this.webauthnAPI.recoverWebauthnCredential()

    assert(credential.publicKey, "No pubkey found")

    this.authenticator = new WebAuthnAuthenticator(
      this.webauthnModuleAddress,
      credential.id,
      Buffer.from(hexToBytes(credential.publicKey as `0x${string}`)),
    )

    if (this.storage.getIsSecretKeyStoredToLocalStorage()) {
      await this.storage.setSecretKeyForWebAuthn(credential.id, credential.userHandle)
    }

    return {
      authenticator: this.authenticator,
      secretkey: credential.userHandle,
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
      console.error("Error getting latest pubkey index via WebAuthn service:", error)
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
      console.error("Error getting pubkey index via WebAuthn service:", error)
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
export interface IWebAuthnAPI {
  createNewWebauthnCredential(
    secretKey: string,
    address: string,
  ): Promise<{ userId: string; credentialId: string; pubkey: Buffer }>
  recoverWebauthnCredential(
    credentialId?: string,
  ): Promise<{ publicKey: string; id: string; userHandle: string }>
  guessPublicKeys(
    credentialId?: string,
  ): Promise<{ signature: SignReturnType; publicKeys: string[]; userHandle: string }>
  /**
   * Sign a challenge using passkey. Used by MobileWebAuthnAuthenticator.
   * Optional - only needed for mobile passkey implementations.
   */
  sign?(challenge: string, credentialId?: string): Promise<SignReturnType & { userHandle: string }>
}

export interface IEventHandler {
  showModal: (show: boolean) => void
}

export class EventHandlerBrowser implements IEventHandler {
  showModal(show: boolean) {
    window.dispatchEvent(new CustomEvent("webauthn:showModal", { detail: show }))
  }
}

export class EventHandlerNode implements IEventHandler {
  showModal(show: boolean) {
    console.log("not implemented")
  }
}

export class WebAuthnAuthenticatorServiceStorageNode
  implements IWebAuthnAuthenticatorServiceStorage
{
  private secretKeyMap: Map<string, string> = new Map()
  private webauthnData:
    | {
        credentialId: string
        pubkey: string
      }
    | undefined

  constructor(webauthnData?: { credentialId: string; pubkey: string }) {
    this.webauthnData = webauthnData
  }

  async getSecretKeyForWebAuthn(credentialId: string): Promise<string | undefined> {
    return this.secretKeyMap.get(credentialId)
  }

  async setSecretKeyForWebAuthn(credentialId: string, secretKey: string): Promise<void> {
    this.secretKeyMap.set(credentialId, secretKey)
  }

  async getWebAuthnCredentialForCurrentAccount(): Promise<
    | {
        credentialId: string
        pubkey: string
      }
    | undefined
  > {
    return this.webauthnData
  }

  getIsSecretKeyStoredToLocalStorage(): boolean {
    return false
  }
}

export const createWebAuthnAuthenticatorService = (
  options: {
    webauthnData?: { credentialId: string; pubkey: string }
    browserStorage?: IWebAuthnAuthenticatorServiceStorage
    webauthnAPI?: IWebAuthnAPI
  },
  wallet?: ObsidionWallet,
  deployer?: BaseAccount,
) => {
  if (typeof window !== "undefined" && options.browserStorage && options.webauthnAPI) {
    return new WebAuthnAuthenticatorService(
      options.browserStorage,
      options.webauthnAPI,
      new EventHandlerBrowser(),
      {
        wallet,
        deployer,
      },
    )
  } else if (typeof window === "undefined" && options.webauthnData) {
    return new WebAuthnAuthenticatorService(
      new WebAuthnAuthenticatorServiceStorageNode(options.webauthnData),
      new WebAuthnAPINode(),
      new EventHandlerNode(),
      {
        wallet,
        deployer,
      },
    )
  } else {
    throw new Error("Invalid options")
  }
}

export class WebAuthnAPINode implements IWebAuthnAPI {
  async createNewWebauthnCredential(
    secretKey: string,
    address: string,
  ): Promise<{ userId: string; credentialId: string; pubkey: Buffer }> {
    throw new Error("Not implemented")
  }

  async recoverWebauthnCredential(
    credentialId?: string,
  ): Promise<{ publicKey: string; id: string; userHandle: string }> {
    throw new Error("Not implemented")
  }

  async guessPublicKeys(
    credentialId?: string,
  ): Promise<{ signature: SignReturnType; publicKeys: string[]; userHandle: string }> {
    throw new Error("Not implemented")
  }

  async sign(
    challenge: string,
    credentialId?: string,
  ): Promise<SignReturnType & { userHandle: string }> {
    throw new Error("Not implemented")
  }

  // These helper methods are stubs for node environment (not implemented)
  // Renamed to avoid conflict with IWebAuthnAPI.sign optional method
  private async _recoverSecp256r1PublicKeys(
    _signature: Pick<SignReturnType, "signature" | "webauthn">,
  ) {
    throw new Error("Not implemented")
  }

  private async _sign(
    _parameters: SignParameters,
  ): Promise<SignReturnType & { userHandle: string }> {
    throw new Error("Not implemented")
  }

  private _parseAsn1Signature(_bytes: Uint8Array) {
    throw new Error("Not implemented")
  }

  private _arrayBufferToHex(_buffer: ArrayBuffer): string {
    throw new Error("Not implemented")
  }
}
