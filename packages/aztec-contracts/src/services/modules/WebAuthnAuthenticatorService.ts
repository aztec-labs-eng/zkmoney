import { hexToBytes } from "viem"
import { type SignReturnType, SignParameters } from "webauthn-p256"
import { assert } from "ts-essentials"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { DeployOptions } from "@aztec/aztec.js/contracts"
import { ExecutionPayload } from "@aztec/stdlib/tx"
import { ObsidionAuthenticatorService, IWebAuthnAuthenticatorServiceStorage } from "./interfaces.js"
import {
  WebAuthnAuthenticator,
  ObsidionAuthenticatorInterface,
} from "../../obsidion/authenticators/index.js"
import { WebauthnModuleContract } from "../../artifacts/WebauthnModule.js"
import { DEFAULT_CONTRACTS } from "../contractService/index.js"
import { BaseAccount } from "@aztec/aztec.js/account"
import { ObsidionWallet } from "../../obsidion/index.js"
import { ServiceContractBase } from "../ServiceBase.js"

let webAuthnLoginInProgress = false

export class WebAuthnAuthenticatorService
  extends ServiceContractBase
  implements ObsidionAuthenticatorService
{
  private deployer: BaseAccount | undefined
  private authenticator: WebAuthnAuthenticator | undefined
  private storage: IWebAuthnAuthenticatorServiceStorage
  private webauthnAPI: IWebAuthnAPI
  private eventHandler: IEventHandler

  constructor(
    storage: IWebAuthnAuthenticatorServiceStorage,
    webauthnAPI: IWebAuthnAPI,
    eventHandler: IEventHandler,
    wallet: ObsidionWallet,
    deployer?: BaseAccount,
  ) {
    super(DEFAULT_CONTRACTS.webauthnModule, wallet)
    this.storage = storage
    this.webauthnAPI = webauthnAPI
    this.eventHandler = eventHandler
    this.deployer = deployer
  }

  private async getModuleContract(address?: AztecAddress): Promise<WebauthnModuleContract> {
    return (await this.getContract(address)) as WebauthnModuleContract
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
    if (!this.deployer) {
      throw new Error("Deployer not initialized")
    }

    return (await this.deployContract(this.deployer, [], options)) as
      | WebauthnModuleContract
      | undefined
  }

  public async getAuthenticator(): Promise<WebAuthnAuthenticator | undefined> {
    if (this.authenticator) {
      return this.authenticator
    }

    try {
      const contractAddress = await this.getContractAddress()

      const webauthnCredential = await this.storage.getWebAuthnCredentialForCurrentAccount()
      if (!webauthnCredential) {
        return undefined
      }

      return new WebAuthnAuthenticator(
        contractAddress,
        webauthnCredential.credentialId,
        Buffer.from(webauthnCredential.pubkey, "hex"),
      )
    } catch {
      return undefined
    }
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
    const contractAddress = await this.getContractAddress()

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
      contractAddress,
      webauthnCredential.credentialId,
      webauthnCredential.pubkey,
    )

    return this.authenticator
  }

  /// only used in import flow
  public async recoverAuthenticator(): Promise<
    { authenticator: ObsidionAuthenticatorInterface; secretkey?: string } | undefined
  > {
    const contractAddress = await this.getContractAddress()

    const credential = await this.webauthnAPI.recoverWebauthnCredential()

    assert(credential.publicKey, "No pubkey found")

    this.authenticator = new WebAuthnAuthenticator(
      contractAddress,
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
   * Scans indices 0-30 and returns the first uninitialized slot.
   *
   * After nuke-lazy refactor: starts from 0 (was 1 when index 0 was reserved).
   *
   * @param accountAddress - The account address for which to get the pubkey index
   * @param authenticatorAddress - Optional: defaults to service's current module address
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

      return BigInt(result)
    } catch (error) {
      console.error("Error getting latest pubkey index via WebAuthn service:", error)
      // Default to 0 if query fails
      return 0n
    }
  }

  /**
   * Find the index of a specific pubkey in the authenticator module.
   * Returns undefined if the pubkey is not installed.
   *
   * After nuke-lazy refactor: returns (bool, Field) tuple where 0 is valid.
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
  ): Promise<bigint | undefined> {
    try {
      const contract = await this.getModuleContract(authenticatorAddress)

      // Convert pubkey bytes to bigint arrays
      const xArray = Array.from(pubkeyX).map((b) => BigInt(b))
      const yArray = Array.from(pubkeyY).map((b) => BigInt(b))

      const result = await contract.methods
        .get_pubkey_index(accountAddress, xArray, yArray)
        .simulate({
          from: accountAddress,
        })

      // Result is now (bool, Field) tuple
      const [found, index] = result as [boolean, bigint]
      if (!found) {
        return undefined
      }

      return index
    } catch (error) {
      console.error("Error getting pubkey index via WebAuthn service:", error)
      return undefined
    }
  }

  /**
   * Get the next available pubkey index from the authenticator module.
   * Scans indices 0-30 and returns the first uninitialized slot.
   *
   * After nuke-lazy refactor: starts from 0 (was 1 when index 0 was reserved).
   *
   * @param accountAddress - The account address for which to get the pubkey index
   * @param authenticatorAddress - Optional: defaults to service's current module address
   * @returns The next available pubkey index (>= 0)
   */
  public async getPublicKeys(
    accountAddress: AztecAddress,
    pubkeyIndex: bigint,
    authenticatorAddress?: AztecAddress,
  ): Promise<{ x: bigint[]; y: bigint[] }> {
    try {
      const contract = await this.getModuleContract(authenticatorAddress)

      const result = await contract.methods.get_pubkey_note(accountAddress, pubkeyIndex).simulate({
        from: accountAddress,
      })

      return { x: result.x, y: result.y }
    } catch (error) {
      console.error("Error getting latest pubkey index via WebAuthn service:", error)
      // Default to 0 if query fails
      return { x: [], y: [] }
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
  wallet: ObsidionWallet,
  deployer?: BaseAccount,
) => {
  if (typeof window !== "undefined" && options.browserStorage && options.webauthnAPI) {
    return new WebAuthnAuthenticatorService(
      options.browserStorage,
      options.webauthnAPI,
      new EventHandlerBrowser(),
      wallet,
      deployer,
    )
  } else if (typeof window === "undefined" && options.webauthnData) {
    return new WebAuthnAuthenticatorService(
      new WebAuthnAuthenticatorServiceStorageNode(options.webauthnData),
      new WebAuthnAPINode(),
      new EventHandlerNode(),
      wallet,
      deployer,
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
