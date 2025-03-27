import { p256, secp256r1 } from "@noble/curves/p256"
import { createWebAuthnCredential, type P256Credential } from "viem/account-abstraction"
import { bytesToHex, concatBytes, hexToBytes, sha256, stringToBytes } from "viem"
import { intersection, range } from "lodash-es"
import {
  JwtInput,
  KernelAuthenticatorInterface,
  WebAuthnAuthenticator,
  WebauthnModuleContract,
} from "@obsidion/kernel"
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
import { AccountStorage, AddressStorage, NetworkStorage } from "../index"
import { assert } from "ts-essentials"
import { AztecAddress, Fr, PXE } from "@aztec/aztec.js"
import { getTestAccount, getPaymentOptions } from "src/utils"
import { KernelAuthenticatorService } from "./interface"

let webAuthnInProgress = false
let deploymentInProgress: Promise<AztecAddress | undefined> | null = null

export class WebAuthnServiceService implements KernelAuthenticatorService {
  private pxe: PXE
  private webauthnModuleAddress: AztecAddress | undefined
  private secretKey: Map<string, Fr> = new Map()
  private authenticator: WebAuthnAuthenticator | undefined
  constructor(pxe: PXE) {
    this.pxe = pxe
  }

  private async getModuleAddress(): Promise<AztecAddress | undefined> {
    if (this.webauthnModuleAddress) {
      return this.webauthnModuleAddress
    }

    const storedAddress = await AddressStorage.getWebAuthnModuleAddress()
    if (storedAddress) {
      this.webauthnModuleAddress = storedAddress
      return storedAddress
    }

    // If deployment is already in progress, wait for it instead of starting a new one
    if (deploymentInProgress) {
      console.log("WebAuthn module deployment already in progress, waiting...")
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

    const deployer = await getTestAccount(this.pxe)
    const options = await getPaymentOptions(this.pxe, true)
    console.log("deployer: ", deployer.getAddress().toString())

    try {
      const webauthnModuleAddress = (
        await WebauthnModuleContract.deploy(deployer).send(options).wait()
      ).contract.address

      this.webauthnModuleAddress = webauthnModuleAddress // store in memory
      await AddressStorage.setWebAuthnModuleAddress(webauthnModuleAddress.toString()) // store in local storage

      return webauthnModuleAddress
    } catch (error) {
      console.error("Error deploying webauthn module: ", error)
    }
  }

  public async getAuthenticator(): Promise<WebAuthnAuthenticator | undefined> {
    console.log("getWebAuthnAuthenticator...: ")

    if (this.authenticator) {
      return this.authenticator
    }

    const webauthnCredential = AccountStorage.getCurrentAccount()?.signKeyConfig.webauthnData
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
    const webauthnCredential = AccountStorage.getCurrentAccount()?.signKeyConfig.webauthnData
    assert(webauthnCredential, "No webauthn data found for current account")

    if (this.secretKey.has(webauthnCredential.credentialId)) {
      return this.secretKey.get(webauthnCredential.credentialId)
    }

    let secretKeyString
    if (isStoreSecretKeyToLocalStorage()) {
      console.log("ebauthnCredential.credentialId: ", webauthnCredential.credentialId)
      secretKeyString = getSecretKeyFromLocalStorage(webauthnCredential.credentialId)
      console.log("secretKeyString: ", secretKeyString)
    } else {
      // Check if WebAuthn is already in progress
      if (webAuthnInProgress) {
        console.log("WebAuthn operation already in progress, waiting...")
        return undefined
      }

      try {
        webAuthnInProgress = true

        // Dispatch event to show the modal
        window.dispatchEvent(new CustomEvent("webauthn:showModal", { detail: true }))

        // Call the guessPublicKeys method
        secretKeyString = (await guessPublicKeys(webauthnCredential.credentialId)).userHandle
      } catch (error) {
        console.error("WebAuthn operation failed:", error)
        return undefined
      } finally {
        // Clean up: hide the modal and reset the flag
        window.dispatchEvent(new CustomEvent("webauthn:showModal", { detail: false }))
        webAuthnInProgress = false
      }
    }

    const secretKey = Fr.fromString(secretKeyString)

    this.secretKey.set(webauthnCredential.credentialId, secretKey)

    return secretKey
  }

  // only used in create flow
  public async createAuthenticator(
    addressIndex: string,
    secretKey: string,
    emailRegistryAddress?: AztecAddress,
    jwtInput?: JwtInput,
  ): Promise<KernelAuthenticatorInterface | undefined> {
    // Create new WebAuthn account
    const webauthnCredential = await createNewWebauthnCredential(secretKey, addressIndex)

    const webauthnModuleAddress = await this.getModuleAddress()
    assert(webauthnModuleAddress, "No webauthn module address found")

    if (webauthnCredential.userId === "") return

    if (isStoreSecretKeyToLocalStorage()) {
      storeSecretKeyToLocalStorage(webauthnCredential.credentialId, secretKey)
    }

    if (emailRegistryAddress && jwtInput) {
      this.authenticator = new WebAuthnAuthenticator(
        webauthnModuleAddress,
        webauthnCredential.credentialId,
        webauthnCredential.pubkey,
        emailRegistryAddress,
        jwtInput,
      )
    } else {
      this.authenticator = new WebAuthnAuthenticator(
        webauthnModuleAddress,
        webauthnCredential.credentialId,
        webauthnCredential.pubkey,
      )
    }

    return this.authenticator
  }

  /// only used in import flow
  public async recoverAuthenticator(): Promise<
    { authenticator: KernelAuthenticatorInterface; secretkey?: string } | undefined
  > {
    const credential = await recoverWebauthnCredential()
    console.log("recovered credential: ", credential)

    const webauthnModuleAddress = await this.getModuleAddress()
    assert(webauthnModuleAddress, "No webauthn module address found")

    this.authenticator = new WebAuthnAuthenticator(
      webauthnModuleAddress,
      credential.id,
      Buffer.from(hexToBytes(credential.publicKey)),
    )

    return {
      authenticator: this.authenticator,
      secretkey: credential.userHandle,
    }
  }
}

export async function createNewWebauthnCredential(
  secretKey: string,
  addressIndex: string,
): Promise<{ userId: string; credentialId: string; pubkey: Buffer }> {
  console.log("createNewWebauthnCredential...: ")

  const network = NetworkStorage.getNetworkSync().type.toUpperCase()
  const username = "Obsidion Wallet:" + network + ":" + getFormattedDate() + ":" + addressIndex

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

  console.log("webauthn credential: ", credential)
  console.log("webauthn pubkey: ", credential.publicKey)
  console.log("webauthn id: ", credential.id)
  console.log("webauthn raw: ", credential.raw)

  return {
    userId: username,
    credentialId: credential.id,
    pubkey: Buffer.from(hexToBytes(credential.publicKey)),
  }
}

export async function recoverWebauthnCredential(credentialId?: string) {
  // doesn't always have acc right

  const firstPair = await guessPublicKeys(credentialId)
  credentialId = credentialId ?? firstPair.signature.raw.id
  const secondPair = await guessPublicKeys(credentialId)
  const inter = intersection(firstPair.publicKeys, secondPair.publicKeys)

  assert(inter.length === 1, `Failed to recover public key: length ${inter.length}`)

  const publicKey = inter[0]
  return {
    publicKey,
    id: credentialId,
    userHandle: firstPair.userHandle,
  }
}

export async function guessPublicKeys(credentialId?: string) {
  const random = bytesToHex(crypto.getRandomValues(new Uint8Array(32)))
  const signature = await sign({
    hash: random,
    credentialId,
  })

  return {
    signature,
    publicKeys: await recoverSecp256r1PublicKeys(signature),
    userHandle: signature.userHandle,
  }
}

export async function recoverSecp256r1PublicKeys(
  signature: Pick<SignReturnType, "signature" | "webauthn">,
) {
  const clientDataJSONHash = hexToBytes(sha256(stringToBytes(signature.webauthn.clientDataJSON)))
  const messageHash = hexToBytes(
    sha256(concatBytes([hexToBytes(signature.webauthn.authenticatorData), clientDataJSONHash])),
  )
  const sig = secp256r1.Signature.fromCompact(hexToBytes(signature.signature))
  return range(2).map((i) => {
    const publicKey = sig.addRecoveryBit(i).recoverPublicKey(messageHash)
    return serializePublicKey(publicKey)
  })
}

export async function sign(
  parameters: SignParameters,
): Promise<SignReturnType & { userHandle: string }> {
  const { getFn = window.navigator.credentials.get.bind(window.navigator.credentials), ...rest } =
    parameters
  const options = getCredentialSignRequestOptions(rest)
  try {
    const credential = (await getFn(options)) as PublicKeyCredential
    assert(credential, "credential request failed.")
    const response = credential.response as AuthenticatorAssertionResponse
    console.log("response.userHandle: ", response.userHandle)
    console.log("response.userHandle hex: ", arrayBufferToHex(response.userHandle!))

    const clientDataJSON = String.fromCharCode(...new Uint8Array(response.clientDataJSON))
    const challengeIndex = clientDataJSON.indexOf('"challenge"')
    const typeIndex = clientDataJSON.indexOf('"type"')

    const signature = parseAsn1Signature(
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
      userHandle: "0x" + arrayBufferToHex(response.userHandle!),
    }
  } catch (error) {
    throw new Error("credential request failed.", { cause: error })
  }
}

export function parseAsn1Signature(bytes: Uint8Array) {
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

function arrayBufferToHex(buffer: ArrayBuffer): string {
  const byteArray = new Uint8Array(buffer)
  const hexString = Array.from(byteArray)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
  return hexString
}

function getFormattedDate(): string {
  const date = new Date()

  const year = date.getFullYear()
  const month = (date.getMonth() + 1).toString().padStart(2, "0") // Months are 0-based
  const day = date.getDate().toString().padStart(2, "0")

  return `${year}/${month}/${day}`
}

export function isStoreSecretKeyToLocalStorage() {
  return import.meta.env.VITE_STORE_SECRET_KEY_TO_LOCAL_STORAGE === "true"
}

export const SECRET_KEY_STORAGE_KEY = "obsidion_secret_keys_in_passkey"

function storeSecretKeyToLocalStorage(credentialId: string, secretKey: string) {
  const existingKeys = localStorage.getItem(SECRET_KEY_STORAGE_KEY)
  const secretKeys = existingKeys ? JSON.parse(existingKeys) : {}
  secretKeys[credentialId] = secretKey
  localStorage.setItem(SECRET_KEY_STORAGE_KEY, JSON.stringify(secretKeys))
}

export function getSecretKeyFromLocalStorage(credentialId: string) {
  const secretKeys = localStorage.getItem(SECRET_KEY_STORAGE_KEY)
  if (!secretKeys) return null
  const parsedKeys = JSON.parse(secretKeys)
  return parsedKeys[credentialId] || null
}