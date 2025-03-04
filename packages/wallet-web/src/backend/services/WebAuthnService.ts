import { p256, secp256r1 } from "@noble/curves/p256"
import { createWebAuthnCredential, type P256Credential } from "viem/account-abstraction"
import { bytesToHex, concatBytes, hexToBytes, sha256, stringToBytes } from "viem"
import { intersection, range } from "lodash-es"
import { WebAuthnAuthenticator, WebauthnModuleContract } from "@obsidion/kernel"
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
import { AccountStorage, AddressStorage, NetworkStorage } from "./index"
import { assert } from "ts-essentials"
import { AztecAddress } from "@aztec/circuits.js"
import { PXE } from "@aztec/aztec.js"
import { getTestAccounts } from "src/utils/testAccounts"
import { getPaymentOptions } from "src/utils/paymentOptions"

export class WebAuthnService {
  private pxe: PXE
  constructor(pxe: PXE) {
    this.pxe = pxe
  }

  private async getWebAuthnModule(sync?: boolean): Promise<string | undefined> {
    console.debug("getWebAuthnModule...")

    const webauthnModuleAddress = await AddressStorage.getWebAuthnModuleAddress()
    console.log("webauthnModuleAddress: ", webauthnModuleAddress)

    const deployer = (await getTestAccounts(this.pxe))[0]
    console.log("deployer: ", deployer.getAddress().toString())

    if (webauthnModuleAddress) {
      try {
        // just to check if the address is valid
        const webauthnModule = await WebauthnModuleContract.at(webauthnModuleAddress, deployer)
        return webauthnModule.address.toString()
      } catch (error) {
        console.error("Error fetching webauthn module: ", error)
        if (!NetworkStorage.isProd()) {
          await AddressStorage.setWebAuthnModuleAddress("")
        }
      }
    } else {
      if (sync) return undefined
      const options = await getPaymentOptions(deployer)
      try {
        const webauthnModuleAddress = (
          await WebauthnModuleContract.deploy(deployer).send(options).wait()
        ).contract.address

        if (!NetworkStorage.isProd()) {
          await AddressStorage.setWebAuthnModuleAddress(webauthnModuleAddress.toString())
        }
        return webauthnModuleAddress.toString()
      } catch (error) {
        console.error("Error deploying webauthn module: ", error)
      }
    }
  }

  public async getWebAuthnAuthenticator(): Promise<WebAuthnAuthenticator | undefined> {
    console.log("getWebAuthnAuthenticator...: ")

    const webauthnCredential = AccountStorage.getCurrentAccount()?.signKeyConfig.webauthnData
    assert(webauthnCredential, "No webauthn data found for current account")

    const webauthnModuleAddress = await this.getWebAuthnModule()
    assert(webauthnModuleAddress, "No webauthn module address found")

    return new WebAuthnAuthenticator(
      AztecAddress.fromString(webauthnModuleAddress),
      webauthnCredential.credentialId,
      Buffer.from(webauthnCredential.pubkey, "hex"),
    )
  }

  public async recoverWebAuthnAuthenticator(
    credentialId?: string,
  ): Promise<{ webAuthnAuthenticator: WebAuthnAuthenticator; userHandle: string } | undefined> {
    // might fetch cred id from EBS and pass it to sign instead.
    const credential = await this.recoverCredential(credentialId)
    console.log("recovered credential: ", credential)

    const webauthnModuleAddress = await this.getWebAuthnModule()
    assert(webauthnModuleAddress, "No webauthn module address found")

    return {
      webAuthnAuthenticator: new WebAuthnAuthenticator(
        AztecAddress.fromString(webauthnModuleAddress),
        credential.id,
        Buffer.from(hexToBytes(credential.publicKey)),
      ),
      userHandle: credential.userHandle,
    }
  }

  public async createWebAuthnAuthenticator(
    secretKey: string,
    addressIndex: string,
  ): Promise<WebAuthnAuthenticator | undefined> {
    // Create new WebAuthn account
    const webauthnCredential = await this.createNewWebauthnCredential(secretKey, addressIndex)

    const webauthnModuleAddress = await this.getWebAuthnModule()
    assert(webauthnModuleAddress, "No webauthn module address found")

    if (webauthnCredential.userId !== "") {
      return new WebAuthnAuthenticator(
        AztecAddress.fromString(webauthnModuleAddress),
        webauthnCredential.credentialId,
        webauthnCredential.pubkey,
      )
    }
  }

  private async createNewWebauthnCredential(
    secretKey: string,
    addressIndex: string,
  ): Promise<{ userId: string; credentialId: string; pubkey: Buffer }> {
    console.log("createNewWebauthnCredential...: ")

    const network = NetworkStorage.getNetwork().type.toUpperCase()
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

  async recoverCredential(credentialId?: string) {
    const firstPair = await this.guessPublicKeys(credentialId)
    credentialId = credentialId ?? firstPair.signature.raw.id
    const secondPair = await this.guessPublicKeys(credentialId)
    const inter = intersection(firstPair.publicKeys, secondPair.publicKeys)

    assert(inter.length === 1, `Failed to recover public key: length ${inter.length}`)

    const publicKey = inter[0]
    return {
      publicKey,
      id: credentialId,
      userHandle: firstPair.userHandle,
    }
  }

  async guessPublicKeys(credentialId?: string) {
    const random = bytesToHex(crypto.getRandomValues(new Uint8Array(32)))
    const signature = await sign({
      hash: random,
      credentialId,
    })

    return {
      signature,
      publicKeys: await this.recoverSecp256r1PublicKeys(signature),
      userHandle: signature.userHandle,
    }
  }

  async recoverSecp256r1PublicKeys(signature: Pick<SignReturnType, "signature" | "webauthn">) {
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
