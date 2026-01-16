import { IWebAuthnAPI } from "@obsidion/sdk"
import { NetworkStorage } from "@obsidion/front-core"
import { p256, secp256r1 } from "@noble/curves/p256"
import { createWebAuthnCredential, type P256Credential } from "viem/account-abstraction"
import { bytesToHex, concatBytes, hexToBytes, sha256, stringToBytes } from "viem"
import { intersection, range } from "lodash-es"
import {
  serializePublicKey,
  type SignReturnType,
  PublicKeyCredential,
  serializeSignature,
  base64UrlToBytes,
  bytesToBase64Url,
  getCredentialSignRequestOptions,
  SignParameters,
} from "webauthn-p256"
import { assert } from "ts-essentials"

export class WebAuthnAPIBrowser implements IWebAuthnAPI {
  async createNewWebauthnCredential(
    secretKey: string,
    name: string,
  ): Promise<{ userId: string; credentialId: string; pubkey: Buffer }> {
    console.log("createNewWebauthnCredential...: ")

    const network = (await NetworkStorage.get().getNetwork()).type.toUpperCase()
    const username = "OBSIDION:" + network + ":" + getFormattedDate() + ":" + name.toUpperCase()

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
    } as unknown as Parameters<typeof createWebAuthnCredential>[0])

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
    const signature = await this.signInternal({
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

  private async signInternal(
    parameters: SignParameters,
  ): Promise<SignReturnType & { userHandle: string }> {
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

function getFormattedDate(): string {
  const date = new Date()

  const year = date.getFullYear()
  const month = (date.getMonth() + 1).toString().padStart(2, "0") // Months are 0-based
  const day = date.getDate().toString().padStart(2, "0")

  return `${year}/${month}/${day}`
}
