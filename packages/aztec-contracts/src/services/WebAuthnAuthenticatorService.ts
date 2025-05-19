import { p256, secp256r1 } from "@noble/curves/p256"
import { createWebAuthnCredential, type P256Credential } from "viem/account-abstraction"
import { bytesToHex, concatBytes, hexToBytes, sha256, stringToBytes } from "viem"
import { intersection, range } from "lodash-es"
import {
  serializePublicKey,
  type SignReturnType,
  PublicKeyCredential,
  CreateCredentialParameters,
  serializeSignature,
  base64UrlToBytes,
  bytesToBase64Url,
  getCredentialSignRequestOptions,
  SignParameters,
} from "webauthn-p256"
import { assert } from "ts-essentials"
import { AccountWallet, AztecAddress, Fr, SendMethodOptions, TxStatus } from "@aztec/aztec.js"
import { KernelAuthenticatorService, IWebAuthnAuthenticatorServiceStorage } from "./interfaces.js"
import {
  WebAuthnAuthenticator,
  KernelAuthenticatorInterface,
} from "../kernel/authenticators/index.js"
import { WebauthnModuleContract } from "../artifacts/WebauthnModule.js"
import { ContractService } from "./ContractService.js"
import { FeePaymentService } from "./FeePaymentService.js"
import { KernelAccountWalletWithKey } from "../kernel/KernelAccountWalletWithKey.js"
import { WebauthnData } from "../kernel/authenticators/WebAuthnAuthenticator.js"

let webAuthnInProgress = false
let deploymentInProgress: Promise<AztecAddress | undefined> | null = null

export class WebAuthnServiceService implements KernelAuthenticatorService {
  private deployer: AccountWallet
  private webauthnModuleAddress: AztecAddress | undefined
  //   private secretKey: Map<string, Fr> = new Map()
  private authenticator: WebAuthnAuthenticator | undefined
  private contractService: ContractService | undefined
  private storage: IWebAuthnAuthenticatorServiceStorage
  private feeService: FeePaymentService
  private userWallet: KernelAccountWalletWithKey
  private webauthnAPI: IWebAuthnAPI
  private eventHandler: IEventHandler

  constructor(
    deployer: AccountWallet,
    userWallet: KernelAccountWalletWithKey,
    storage: IWebAuthnAuthenticatorServiceStorage,
    feeService: FeePaymentService,
    webauthnAPI: IWebAuthnAPI,
    eventHandler: IEventHandler,
  ) {
    this.deployer = deployer
    this.userWallet = userWallet
    this.storage = storage
    this.feeService = feeService
    this.webauthnAPI = webauthnAPI
    this.eventHandler = eventHandler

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

  private async getModuleAddress(): Promise<AztecAddress | undefined> {
    if (this.webauthnModuleAddress) {
      return this.webauthnModuleAddress
    }

    // const storedAddress = await this.storage.getWebAuthnModuleAddress()

    if (this.contractService) {
      const storedAddress = await this.contractService.getContractAddress("webauthnModule")
      if (storedAddress) {
        this.webauthnModuleAddress = storedAddress
        return storedAddress
      }
    }

    // If deployment is already in progress, wait for it instead of starting a new one
    if (deploymentInProgress) {
      return deploymentInProgress
    }

    // Start deployment and store the promise globally
    deploymentInProgress = this.deployModule()

    try {
      const moduleAddress = await deploymentInProgress
      if (!moduleAddress) return undefined

      this.webauthnModuleAddress = moduleAddress
      return moduleAddress
    } finally {
      // Clear the global deployment promise when done
      deploymentInProgress = null
    }
  }

  private async deployModule(): Promise<AztecAddress | undefined> {
    console.debug("deployWebAuthnModule...")

    try {
      if (!this.contractService) {
        throw new Error("ContractService not initialized")
      }

      const artifact = await this.contractService.getArtifactForContract("webauthnModule")
      const options = await this.feeService.getPaymentOptions(true)

      const webauthnModuleAddress = (
        await WebauthnModuleContract.deploy(this.deployer, artifact).send(options).wait()
      ).contract.address

      this.webauthnModuleAddress = webauthnModuleAddress // store in memory
      //   await this.storage.setWebAuthnModuleAddress(webauthnModuleAddress)

      return webauthnModuleAddress
    } catch (error) {
      console.error("Error deploying webauthn module: ", error)
    }
  }

  public async getAuthenticator(): Promise<WebAuthnAuthenticator | undefined> {
    if (this.authenticator) {
      return this.authenticator
    }

    const webauthnCredential = this.storage.getWebAuthnCredentialForCurrentAccount()
    assert(webauthnCredential, "No webauthn data found for current account")

    const webauthnModuleAddress = await this.getModuleAddress()
    assert(webauthnModuleAddress, "No webauthn module address found")

    return new WebAuthnAuthenticator(
      webauthnModuleAddress,
      webauthnCredential.credentialId,
      Buffer.from(webauthnCredential.pubkey, "hex"),
    )
  }

  public clearAuthenticator() {
    this.authenticator = undefined
  }

  public async getSecretKey(): Promise<Fr | undefined> {
    const webauthnCredential = this.storage.getWebAuthnCredentialForCurrentAccount()
    assert(webauthnCredential, "No webauthn data found for current account")

    // if (this.secretKey.has(webauthnCredential.credentialId)) {
    //   return this.secretKey.get(webauthnCredential.credentialId)
    // }

    let secretKeyString
    // if (isStoreSecretKeyToLocalStorage()) {
    if (this.storage.getIsSecretKeyStoredToLocalStorage()) {
      //   secretKeyString = getSecretKeyFromLocalStorage(webauthnCredential.credentialId)
      secretKeyString = this.storage.getSecretKeyForWebAuthn(webauthnCredential.credentialId)
    } else {
      // Check if WebAuthn is already in progress
      if (webAuthnInProgress) {
        return undefined
      }

      try {
        webAuthnInProgress = true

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
        webAuthnInProgress = false
      }
    }

    if (!secretKeyString) {
      throw new Error("No secret key found for current account")
    }

    const secretKey = Fr.fromString(secretKeyString)
    // this.secretKey.set(webauthnCredential.credentialId, secretKey)

    return secretKey
  }

  // only used in create flow
  public async createAuthenticator(
    addressIndex: string,
    secretKey: string,
  ): Promise<KernelAuthenticatorInterface | undefined> {
    // Create new WebAuthn account
    const webauthnCredential = await this.webauthnAPI.createNewWebauthnCredential(
      secretKey,
      addressIndex,
      "",
    )

    const webauthnModuleAddress = await this.getModuleAddress()
    assert(webauthnModuleAddress, "No webauthn module address found")

    if (webauthnCredential.userId === "") return

    // if (isStoreSecretKeyToLocalStorage()) {
    //   storeSecretKeyToLocalStorage(webauthnCredential.credentialId, secretKey)
    // }
    if (this.storage.getIsSecretKeyStoredToLocalStorage()) {
      this.storage.setSecretKeyForWebAuthn(webauthnCredential.credentialId, secretKey)
    }

    this.authenticator = new WebAuthnAuthenticator(
      webauthnModuleAddress,
      webauthnCredential.credentialId,
      webauthnCredential.pubkey,
    )

    return this.authenticator
  }

  /// only used in import flow
  public async recoverAuthenticator(): Promise<
    { authenticator: KernelAuthenticatorInterface; secretkey?: string } | undefined
  > {
    const credential = await this.webauthnAPI.recoverWebauthnCredential()

    const webauthnModuleAddress = await this.getModuleAddress()
    assert(webauthnModuleAddress, "No webauthn module address found")

    assert(credential.publicKey, "No pubkey found")

    this.authenticator = new WebAuthnAuthenticator(
      webauthnModuleAddress,
      credential.id,
      Buffer.from(hexToBytes(credential.publicKey as `0x${string}`)),
    )

    // if (isStoreSecretKeyToLocalStorage()) {
    // storeSecretKeyToLocalStorage(credential.id, credential.userHandle)
    // }
    if (this.storage.getIsSecretKeyStoredToLocalStorage()) {
      this.storage.setSecretKeyForWebAuthn(credential.id, credential.userHandle)
    }

    return {
      authenticator: this.authenticator,
      secretkey: credential.userHandle,
    }
  }

  async rotate(newAuthKey: WebauthnData, options?: SendMethodOptions) {
    if (!this.contractService) {
      throw new Error("ContractService not initialized")
    }

    const signingPubKeysX = Array.from(newAuthKey.publicKey.subarray(0, 32), (byte) => BigInt(byte))
    const signingPubKeysY = Array.from(newAuthKey.publicKey.subarray(32, 64), (byte) =>
      BigInt(byte),
    )

    try {
      const webauthnModule = await this.contractService.getContract(
        "webauthnModule",
        this.userWallet,
      )

      if (!webauthnModule) {
        throw new Error("Webauthn module contract not found")
      }

      const module = webauthnModule as WebauthnModuleContract
      const result = module.methods.rotate(signingPubKeysX, signingPubKeysY).send(options)
      const tx = await result.wait()

      console.log("Rotation tx: ", tx.txHash.toString())
      if (tx.status === TxStatus.SUCCESS) {
        this.authenticator?.rotate(newAuthKey)
      } else {
        throw new Error("Rotation failed")
      }
    } catch (error) {
      console.error("Error rotating auth key: ", error)
    }
  }
}

function getFormattedDate(): string {
  const date = new Date()

  const year = date.getFullYear()
  const month = (date.getMonth() + 1).toString().padStart(2, "0") // Months are 0-based
  const day = date.getDate().toString().padStart(2, "0")

  return `${year}/${month}/${day}`
}

// export function isStoreSecretKeyToLocalStorage() {
//   return import.meta.env.VITE_STORE_SECRET_KEY_TO_LOCAL_STORAGE === "true"
// }

// export const SECRET_KEY_STORAGE_KEY = "obsidion_secret_keys_in_passkey"

// function storeSecretKeyToLocalStorage(credentialId: string, secretKey: string) {
//   const existingKeys = localStorage.getItem(SECRET_KEY_STORAGE_KEY)
//   const secretKeys = existingKeys ? JSON.parse(existingKeys) : {}
//   secretKeys[credentialId] = secretKey
//   localStorage.setItem(SECRET_KEY_STORAGE_KEY, JSON.stringify(secretKeys))
// }

// export function getSecretKeyFromLocalStorage(credentialId: string): string | null {
//   const secretKeys = localStorage.getItem(SECRET_KEY_STORAGE_KEY)
//   if (!secretKeys) return null
//   const parsedKeys = JSON.parse(secretKeys)
//   return parsedKeys[credentialId] || null
// }

// export class WebAuthnAuthenticatorServiceStorageNode
//   implements WebAuthnAuthenticatorServiceStorage
// {
//   private webauthnModuleAddress: AztecAddress | undefined
//   private webauthnSecretKey: string | undefined

//   getWebAuthnModuleAddress(): AztecAddress | undefined {
//     return this.webauthnModuleAddress
//   }

//   setWebAuthnModuleAddress(address: AztecAddress) {
//     this.webauthnModuleAddress = address
//   }

//   getWebAuthnSecretKeyForCurrentAccount(): string | undefined {
//     return this.webauthnSecretKey
//   }

//   setWebAuthnSecretKeyForCurrentAccount(key: string) {
//     this.webauthnSecretKey = key
//   }
// }

export interface IWebAuthnAPI {
  createNewWebauthnCredential(
    secretKey: string,
    addressIndex: string,
    username: string,
  ): Promise<{ userId: string; credentialId: string; pubkey: Buffer }>
  recoverWebauthnCredential(
    credentialId?: string,
  ): Promise<{ publicKey: string; id: string; userHandle: string }>
  guessPublicKeys(
    credentialId?: string,
  ): Promise<{ signature: SignReturnType; publicKeys: string[]; userHandle: string }>
}

export class WebAuthnAPIBrowser implements IWebAuthnAPI {
  async createNewWebauthnCredential(
    secretKey: string,
    addressIndex: string,
    username: string,
  ): Promise<{ userId: string; credentialId: string; pubkey: Buffer }> {
    console.log("createNewWebauthnCredential...: ")

    //   const network = NetworkStorage.getNetworkSync().type.toUpperCase()
    //   const username = "Obsidion Wallet:" + network + ":" + getFormattedDate() + ":" + addressIndex
    // const username = "test"

    const credential: P256Credential = await createWebAuthnCredential({
      user: {
        name: username, // ≒ display name if displayName field is not specified
        id: hexToBytes(secretKey as `0x${string}`),
      },
      authenticatorSelection: {
        // With authenticatorAttachment set to "platform",
        // Users will not see options for Browser-Profile Storage,
        // Hardware security keys like YubiKey, SoloKey, or Titan.
        // Cloud-based passkey managers like 1Password or Dashlane

        // *Brave is an execption as you still see "browser profile"
        // but it's actually storing credential in platform-level storgae.
        authenticatorAttachment: "platform",

        // To never allow even this app to get credential w/o authnetication, e.g. touch id.
        userVerification: "required",

        // To force passkey credential to be discoverable in selector popup.
        residentKey: "required",
        requireResidentKey: true,
      },

      // To Make sure passkeys created on this domain are only used on this domain
      // TODO: change to the actual domain in prod
      rp: {
        name: "Obsidion Wallet",
        id: window.location.hostname,
      },
      // this helps verify that the authenticator being used is a genuine platform-level authenticator
      attestation: "direct",
      pubKeyCredParams: [
        { type: "public-key", alg: -257 },
        { type: "public-key", alg: -7 },
      ],
      // extensions: {
      // TODO 1: RPF extension
      // WebAuthn uses the same structure for registration
      // as authentication.
      // While it looks like we are asking the authenticator
      // to evaluate a PRF over the salt, this is more
      // of a not equals null, not empty check that sets
      // the authenticator up for future PRF use.
      // prf: {
      // 	eval: {
      // 		first: new Uint8Array([]),
      // 	},
      // },
      // TODO2: Large blob
      // e.g. https://github.com/Sednaoui/eth-berlin-2024/blob/main/src/logic/passkeys.ts
      // largeBlob: {
      // 	support: "required", // Or "required".
      // },
      // },
    } as CreateCredentialParameters)

    return {
      userId: username,
      credentialId: credential.id,
      pubkey: Buffer.from(hexToBytes(credential.publicKey)),
    }
  }

  async recoverWebauthnCredential(credentialId?: string) {
    // doesn't always have acc right

    const firstPair = await this.guessPublicKeys(credentialId)
    credentialId = credentialId ?? firstPair.signature.raw.id
    const secondPair = await this.guessPublicKeys(credentialId)
    const inter = intersection(firstPair.publicKeys, secondPair.publicKeys)

    assert(inter.length === 1, `Failed to recover public key: length ${inter.length}`)

    const publicKey = inter[0]
    return {
      publicKey: publicKey as string,
      id: credentialId,
      userHandle: firstPair.userHandle,
    }
  }

  async guessPublicKeys(credentialId?: string) {
    const random = bytesToHex(crypto.getRandomValues(new Uint8Array(32)))
    const signature = await this.sign({
      hash: random,
      credentialId,
    })

    return {
      signature,
      publicKeys: await this.recoverSecp256r1PublicKeys(signature),
      userHandle: signature.userHandle,
    }
  }

  private async recoverSecp256r1PublicKeys(
    signature: Pick<SignReturnType, "signature" | "webauthn">,
  ) {
    const clientDataJSONHash = hexToBytes(sha256(stringToBytes(signature.webauthn.clientDataJSON)))
    const messageHash = hexToBytes(
      sha256(concatBytes([hexToBytes(signature.webauthn.authenticatorData), clientDataJSONHash])),
    )
    const sig = secp256r1.Signature.fromCompact(hexToBytes(signature.signature))
    return range(2).map((i: number) => {
      const publicKey = sig.addRecoveryBit(i).recoverPublicKey(messageHash)
      return serializePublicKey(publicKey)
    })
  }

  private async sign(parameters: SignParameters): Promise<SignReturnType & { userHandle: string }> {
    const { getFn = window.navigator.credentials.get.bind(window.navigator.credentials), ...rest } =
      parameters
    const options = getCredentialSignRequestOptions(rest)
    try {
      const credential = (await getFn(options)) as PublicKeyCredential
      assert(credential, "credential request failed.")
      const response = credential.response as AuthenticatorAssertionResponse

      const clientDataJSON = String.fromCharCode(...new Uint8Array(response.clientDataJSON))
      const challengeIndex = clientDataJSON.indexOf('"challenge"')
      const typeIndex = clientDataJSON.indexOf('"type"')

      const signature = this.parseAsn1Signature(
        base64UrlToBytes(bytesToBase64Url(new Uint8Array(response.signature))),
      )

      return {
        signature: serializeSignature(signature),
        webauthn: {
          authenticatorData: bytesToHex(new Uint8Array(response.authenticatorData)),
          clientDataJSON,
          challengeIndex,
          typeIndex,
          userVerificationRequired: options.publicKey!.userVerification === "required",
        },
        raw: credential as globalThis.PublicKeyCredential,
        userHandle: "0x" + this.arrayBufferToHex(response.userHandle!),
      }
    } catch (error) {
      throw new Error("credential request failed.", { cause: error })
    }
  }

  private parseAsn1Signature(bytes: Uint8Array) {
    const r_start = bytes[4] === 0 ? 5 : 4
    const r_end = r_start + 32
    const s_start = bytes[r_end + 2] === 0 ? r_end + 3 : r_end + 2

    const r = BigInt(bytesToHex(bytes.slice(r_start, r_end)))
    const s = BigInt(bytesToHex(bytes.slice(s_start)))
    const n = p256.CURVE.n

    return {
      r,
      s: s > n / 2n ? n - s : s,
    }
  }

  private arrayBufferToHex(buffer: ArrayBuffer): string {
    const byteArray = new Uint8Array(buffer)
    const hexString = Array.from(byteArray)
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("")
    return hexString
  }
}

interface IEventHandler {
  showModal: (show: boolean) => void
}

class EventHandlerBrowser implements IEventHandler {
  showModal(show: boolean) {
    window.dispatchEvent(new CustomEvent("webauthn:showModal", { detail: show }))
  }
}

class EventHandlerNode implements IEventHandler {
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

  getSecretKeyForWebAuthn(credentialId: string): string | undefined {
    return this.secretKeyMap.get(credentialId)
  }

  setSecretKeyForWebAuthn(credentialId: string, secretKey: string): void {
    this.secretKeyMap.set(credentialId, secretKey)
  }

  getWebAuthnCredentialForCurrentAccount():
    | {
        credentialId: string
        pubkey: string
      }
    | undefined {
    return this.webauthnData
  }

  getIsSecretKeyStoredToLocalStorage(): boolean {
    return false
  }
}

export const createWebAuthnAuthenticatorService = (
  deployer: AccountWallet,
  userWallet: KernelAccountWalletWithKey,
  feeService: FeePaymentService,
  webauthnAPI: IWebAuthnAPI,
  eventHandler: IEventHandler,
  options: {
    webauthnData?: { credentialId: string; pubkey: string }
    browserStorage?: IWebAuthnAuthenticatorServiceStorage
  },
) => {
  if (typeof window !== "undefined" && options.browserStorage) {
    return new WebAuthnServiceService(
      deployer,
      userWallet,
      options.browserStorage,
      feeService,
      webauthnAPI,
      eventHandler,
    )
  } else if (typeof window === "undefined" && options.webauthnData) {
    return new WebAuthnServiceService(
      deployer,
      userWallet,
      new WebAuthnAuthenticatorServiceStorageNode(options.webauthnData),
      feeService,
      webauthnAPI,
      eventHandler,
    )
  } else {
    throw new Error("Invalid options")
  }
}
