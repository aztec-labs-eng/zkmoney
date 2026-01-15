import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AuthWitness } from "@aztec/stdlib/auth-witness"
import { padDeploymentArgs, padWitness, AUTH_TYPE } from "../../utils/index.js"
import { toBytes, stringToHex } from "viem"
import { ObsidionAuthenticatorBase, SIGNATURE_INDEX } from "./ObsidionAuthenticatorBase.js"
import { assert } from "ts-essentials"
import { type SignReturnType } from "webauthn-p256"

export type WebauthnData = {
  credentialId: string
  publicKey: Buffer
}

/**
 * Signature data returned from passkey signing.
 * Extends SignReturnType from webauthn-p256 with userHandle.
 */
export type PasskeySignResult = SignReturnType & { userHandle: string }

/**
 * Function type for passkey signing
 */
export type PasskeySignFunction = (
  challenge: string,
  credentialId?: string,
) => Promise<PasskeySignResult>

// WebAuthn-specific witness layout indices
// Must match webauthn_authwit.nr layout!
// Layout: [0]: authmod_address, [1]: pubkey_index, [2-65]: signature,
//         [66-102]: authenticator_data, [103]: client_data_json_len, [104+]: client_data_json
const AUTHENTICATOR_DATA_INDEX = 66 // SIGNATURE_INDEX(2) + 64
const CLIENT_DATA_JSON_LEN_INDEX = 103 // 66 + 37
const CLIENT_DATA_JSON_INDEX = 104

/**
 * MobileWebAuthnAuthenticator - WebAuthn authenticator for mobile platforms
 *
 * Unlike WebAuthnAuthenticator (browser), this does NOT use viem's toWebAuthnAccount
 * which relies on navigator.credentials.get(). Instead, it uses an injected signing
 * function that calls react-native-passkey on mobile.
 */
export class MobileWebAuthnAuthenticator extends ObsidionAuthenticatorBase {
  private authKey: WebauthnData | null = null
  private signFunction: PasskeySignFunction

  constructor(
    address: AztecAddress,
    credentialId: string,
    publicKey: Buffer,
    signFunction: PasskeySignFunction,
  ) {
    super(address)
    this.authKey = {
      credentialId,
      publicKey,
    }
    this.signFunction = signFunction
  }

  getAuthKey(): WebauthnData {
    assert(this.authKey, "Auth key is not set")
    return this.authKey
  }

  getAuthType(): AUTH_TYPE {
    return AUTH_TYPE.WEB_AUTHN
  }

  async getPubkeys(): Promise<[Buffer<ArrayBufferLike>, Buffer<ArrayBufferLike>]> {
    return [
      this.getAuthKey().publicKey.subarray(0, 32),
      this.getAuthKey().publicKey.subarray(32, 64),
    ]
  }

  async getInstallKeys(): Promise<Fr[]> {
    const signingPublicKey = this.getAuthKey().publicKey
    return padDeploymentArgs(signingPublicKey)
  }

  /**
   * Create an auth witness by signing with the passkey.
   *
   * Uses the injected signFunction instead of viem's browser-based WebAuthn.
   *
   * Witness layout (matches WebauthnAuthWitness in Noir webauthn_authwit.nr):
   * [0]: authmod_address
   * [1]: pubkey_index
   * [2-65]: signature (64 bytes)
   * [66-102]: authenticator_data (37 bytes)
   * [103]: client_data_json_len
   * [104-359]: client_data_json (up to 256 bytes)
   */
  async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
    console.log("[MobileWebAuthn] ═══════════════════════════════════════════")
    console.log("[MobileWebAuthn] createAuthWit starting...")
    console.log("[MobileWebAuthn] messageHash:", messageHash.toString())
    console.log("[MobileWebAuthn] messageHash type:", typeof messageHash)
    console.log("[MobileWebAuthn] messageHash === undefined:", messageHash === undefined)

    // Get base witness (indices 0-1: authmod_address, pubkey_index)
    console.log("[MobileWebAuthn] Calling createAuthWitBase...")
    const baseWitness = await this.createAuthWitBase()
    console.log("[MobileWebAuthn] baseWitness length:", baseWitness.length)
    console.log("[MobileWebAuthn] SIGNATURE_INDEX:", SIGNATURE_INDEX)
    console.log("[MobileWebAuthn] AUTHENTICATOR_DATA_INDEX:", AUTHENTICATOR_DATA_INDEX)
    console.log("[MobileWebAuthn] CLIENT_DATA_JSON_LEN_INDEX:", CLIENT_DATA_JSON_LEN_INDEX)
    console.log("[MobileWebAuthn] CLIENT_DATA_JSON_INDEX:", CLIENT_DATA_JSON_INDEX)

    const authKey = this.getAuthKey()
    console.log("[MobileWebAuthn] credentialId:", authKey.credentialId)
    console.log("[MobileWebAuthn] publicKey length:", authKey.publicKey.length)

    // Use the injected sign function (from PasskeyAPIMobile) instead of browser WebAuthn
    console.log("[MobileWebAuthn] Calling signFunction...")
    const sig = await this.signFunction(messageHash.toString(), authKey.credentialId)

    console.log("[MobileWebAuthn] --- Signature received ---")
    console.log("[MobileWebAuthn] sig:", !!sig)
    console.log("[MobileWebAuthn] sig.signature:", sig.signature)
    console.log("[MobileWebAuthn] sig.signature type:", typeof sig.signature)
    console.log("[MobileWebAuthn] sig.webauthn:", !!sig.webauthn)
    console.log("[MobileWebAuthn] sig.webauthn.authenticatorData:", sig.webauthn.authenticatorData)
    console.log(
      "[MobileWebAuthn] sig.webauthn.authenticatorData type:",
      typeof sig.webauthn.authenticatorData,
    )
    console.log(
      "[MobileWebAuthn] sig.webauthn.clientDataJSON length:",
      sig.webauthn.clientDataJSON.length,
    )
    console.log("[MobileWebAuthn] sig.webauthn.challengeIndex:", sig.webauthn.challengeIndex)
    console.log("[MobileWebAuthn] sig.webauthn.typeIndex:", sig.webauthn.typeIndex)

    // Convert to bytes
    console.log("[MobileWebAuthn] --- Converting to bytes ---")

    console.log("[MobileWebAuthn] Converting signature to bytes...")
    const signatureBytes = Array.from(toBytes(sig.signature))
    console.log("[MobileWebAuthn] signatureBytes length:", signatureBytes.length)
    console.log(
      "[MobileWebAuthn] signatureBytes has undefined:",
      signatureBytes.some((b) => b === undefined),
    )

    console.log("[MobileWebAuthn] Converting authenticatorData to bytes...")
    const authenticatorDataBytes = Array.from(toBytes(sig.webauthn.authenticatorData))
    console.log("[MobileWebAuthn] authenticatorDataBytes length:", authenticatorDataBytes.length)
    console.log(
      "[MobileWebAuthn] authenticatorDataBytes has undefined:",
      authenticatorDataBytes.some((b) => b === undefined),
    )

    console.log("[MobileWebAuthn] Converting clientDataJSON to hex then bytes...")
    const clientDataJSONHex = stringToHex(sig.webauthn.clientDataJSON)
    console.log("[MobileWebAuthn] clientDataJSON as hex:", clientDataJSONHex.slice(0, 100) + "...")
    const clientDataJSONBytes = Array.from(toBytes(clientDataJSONHex))
    console.log("[MobileWebAuthn] clientDataJSONBytes length:", clientDataJSONBytes.length)
    console.log(
      "[MobileWebAuthn] clientDataJSONBytes has undefined:",
      clientDataJSONBytes.some((b) => b === undefined),
    )

    console.log("[MobileWebAuthn] --- Building witness ---")

    // Add signature at indices 2-65 (64 bytes)
    console.log(
      "[MobileWebAuthn] Adding signature at indices",
      SIGNATURE_INDEX,
      "to",
      SIGNATURE_INDEX + 63,
    )
    for (let i = 0; i < 64; i++) {
      const byteVal = signatureBytes[i] ?? 0
      if (byteVal === undefined) {
        console.error("[MobileWebAuthn] UNDEFINED byte at signature index:", i)
      }
      try {
        baseWitness[SIGNATURE_INDEX + i] = new Fr(byteVal)
      } catch (frErr: any) {
        console.error(
          "[MobileWebAuthn] ERROR creating Fr at signature index",
          i,
          ":",
          frErr?.message,
        )
        throw frErr
      }
    }
    console.log("[MobileWebAuthn] Added signature, witness length now:", baseWitness.length)

    // Add authenticator_data at indices 66-102 (37 bytes)
    console.log(
      "[MobileWebAuthn] Adding authenticatorData at indices",
      AUTHENTICATOR_DATA_INDEX,
      "to",
      AUTHENTICATOR_DATA_INDEX + 36,
    )
    for (let i = 0; i < 37; i++) {
      const byteVal = authenticatorDataBytes[i] ?? 0
      if (byteVal === undefined) {
        console.error("[MobileWebAuthn] UNDEFINED byte at authenticatorData index:", i)
      }
      try {
        baseWitness[AUTHENTICATOR_DATA_INDEX + i] = new Fr(byteVal)
      } catch (frErr: any) {
        console.error(
          "[MobileWebAuthn] ERROR creating Fr at authenticatorData index",
          i,
          ":",
          frErr?.message,
        )
        throw frErr
      }
    }
    console.log("[MobileWebAuthn] Added authenticatorData, witness length now:", baseWitness.length)

    // Add client_data_json_len at index 103
    console.log(
      "[MobileWebAuthn] Adding clientDataJSON length at index",
      CLIENT_DATA_JSON_LEN_INDEX,
    )
    try {
      baseWitness[CLIENT_DATA_JSON_LEN_INDEX] = new Fr(clientDataJSONBytes.length)
    } catch (frErr: any) {
      console.error("[MobileWebAuthn] ERROR creating Fr for clientDataJSON length:", frErr?.message)
      throw frErr
    }
    console.log(
      "[MobileWebAuthn] Added clientDataJSON length, witness length now:",
      baseWitness.length,
    )

    // Add client_data_json at indices 104+ (up to 256 bytes)
    console.log(
      "[MobileWebAuthn] Adding clientDataJSON at indices",
      CLIENT_DATA_JSON_INDEX,
      "to",
      CLIENT_DATA_JSON_INDEX + clientDataJSONBytes.length - 1,
    )
    for (let i = 0; i < clientDataJSONBytes.length; i++) {
      const byteVal = clientDataJSONBytes[i]
      if (byteVal === undefined) {
        console.error("[MobileWebAuthn] UNDEFINED byte at clientDataJSON index:", i)
      }
      try {
        baseWitness[CLIENT_DATA_JSON_INDEX + i] = new Fr(byteVal!)
      } catch (frErr: any) {
        console.error(
          "[MobileWebAuthn] ERROR creating Fr at clientDataJSON index",
          i,
          ":",
          frErr?.message,
        )
        throw frErr
      }
    }
    console.log("[MobileWebAuthn] Added clientDataJSON, witness length now:", baseWitness.length)

    // Check for gaps/undefined in baseWitness before padding
    console.log("[MobileWebAuthn] --- Checking witness for undefined values ---")
    let undefinedCount = 0
    for (let i = 0; i < baseWitness.length; i++) {
      if (baseWitness[i] === undefined) {
        undefinedCount++
        if (undefinedCount <= 10) {
          console.error("[MobileWebAuthn] UNDEFINED at witness index:", i)
        }
      }
    }
    if (undefinedCount > 10) {
      console.error("[MobileWebAuthn] ... and", undefinedCount - 10, "more undefined values")
    }
    console.log("[MobileWebAuthn] Total undefined values in witness:", undefinedCount)

    // Pad to MAX_WITNESS_LEN
    console.log("[MobileWebAuthn] Calling padWitness...")
    const witness = padWitness(baseWitness)
    console.log("[MobileWebAuthn] Final witness length (after padding):", witness.length)

    console.log("[MobileWebAuthn] Creating AuthWitness...")
    try {
      const authWitness = new AuthWitness(messageHash, witness)
      console.log("[MobileWebAuthn] AuthWitness created successfully")
      console.log("[MobileWebAuthn] ═══════════════════════════════════════════")
      return authWitness
    } catch (awErr: any) {
      console.error("[MobileWebAuthn] ERROR creating AuthWitness:", awErr?.message)
      throw awErr
    }
  }
}
