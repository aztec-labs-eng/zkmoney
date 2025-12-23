import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AuthWitness } from "@aztec/stdlib/auth-witness"
import { padDeploymentArgs, padWitness, AUTH_TYPE } from "../../utils/index.js"
import { toBytes, stringToHex } from "viem"
import { ObsidionAuthenticatorBase, SIGNATURE_INDEX } from "./ObsidionAuthenticatorBase.js"
import { assert } from "ts-essentials"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"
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

// WebAuthn-specific witness layout indices (after base witness)
const AUTHENTICATOR_DATA_INDEX = 131 // 67 + 64
const CLIENT_DATA_JSON_LEN_INDEX = 168 // 131 + 37
const CLIENT_DATA_JSON_INDEX = 169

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

  async getPubkeys(): Promise<Buffer> {
    return this.getAuthKey().publicKey
  }

  async getInstallKeys(): Promise<Fr[]> {
    const signingPublicKey = await this.getPubkeys()
    return padDeploymentArgs(signingPublicKey)
  }

  async getSalt(): Promise<Fr> {
    const signingPublicKey = await this.getPubkeys()
    console.log("[MobileWebAuthn] signingPublicKey length:", signingPublicKey.length)

    // Log the signing public key (64 bytes total: 32 bytes x + 32 bytes y)
    if (signingPublicKey.length !== 64) {
      console.warn(
        `[MobileWebAuthn] WARNING: Expected 64-byte public key, got ${signingPublicKey.length} bytes`,
      )
    }

    const args = [this.address.toField(), ...signingPublicKey]
    const saltHash = await poseidon2HashWithSeparator(args, 83657684)
    return saltHash
  }

  /**
   * Create an auth witness by signing with the passkey.
   *
   * Uses the injected signFunction instead of viem's browser-based WebAuthn.
   *
   * Witness layout (matches WebauthnAuthWitness in Noir):
   * [0-66]: Base witness (authmod_address, pubkeys, class_id, pubkey_index)
   * [67-130]: signature (64 bytes)
   * [131-167]: authenticator_data (37 bytes)
   * [168]: client_data_json_len
   * [169+]: client_data_json (up to 256 bytes)
   */
  async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
    console.log("[MobileWebAuthn] ═══════════════════════════════════════════")
    console.log("[MobileWebAuthn] createAuthWit...")
    console.log("[MobileWebAuthn] messageHash:", messageHash.toString())

    // Get base witness (indices 0-66)
    const baseWitness = await this.createAuthWitBase()

    const authKey = this.getAuthKey()
    console.log("[MobileWebAuthn] credentialId:", authKey.credentialId)
    console.log("[MobileWebAuthn] publicKey length:", authKey.publicKey.length)

    // Use the injected sign function (from PasskeyAPIMobile) instead of browser WebAuthn
    console.log("[MobileWebAuthn] Calling signFunction...")
    const sig = await this.signFunction(messageHash.toString(), authKey.credentialId)

    console.log("[MobileWebAuthn] --- Signature received ---")
    console.log("[MobileWebAuthn] sig.signature:", sig.signature)
    console.log("[MobileWebAuthn] sig.webauthn.authenticatorData:", sig.webauthn.authenticatorData)
    console.log(
      "[MobileWebAuthn] sig.webauthn.clientDataJSON length:",
      sig.webauthn.clientDataJSON.length,
    )
    console.log("[MobileWebAuthn] sig.webauthn.challengeIndex:", sig.webauthn.challengeIndex)
    console.log("[MobileWebAuthn] sig.webauthn.typeIndex:", sig.webauthn.typeIndex)

    // Convert to bytes
    console.log("[MobileWebAuthn] --- Converting to bytes ---")
    const signatureBytes = Array.from(toBytes(sig.signature))
    console.log("[MobileWebAuthn] signatureBytes length:", signatureBytes.length)

    const authenticatorDataBytes = Array.from(toBytes(sig.webauthn.authenticatorData))
    console.log("[MobileWebAuthn] authenticatorDataBytes length:", authenticatorDataBytes.length)

    const clientDataJSONHex = stringToHex(sig.webauthn.clientDataJSON)
    console.log("[MobileWebAuthn] clientDataJSON as hex:", clientDataJSONHex.slice(0, 100) + "...")
    const clientDataJSONBytes = Array.from(toBytes(clientDataJSONHex))
    console.log("[MobileWebAuthn] clientDataJSONBytes length:", clientDataJSONBytes.length)

    console.log("[MobileWebAuthn] --- Building witness ---")

    // Add signature at indices 67-130 (64 bytes)
    for (let i = 0; i < 64; i++) {
      baseWitness[SIGNATURE_INDEX + i] = new Fr(signatureBytes[i] ?? 0)
    }
    console.log("[MobileWebAuthn] Added signature at indices 67-130")

    // Add authenticator_data at indices 131-167 (37 bytes)
    for (let i = 0; i < 37; i++) {
      baseWitness[AUTHENTICATOR_DATA_INDEX + i] = new Fr(authenticatorDataBytes[i] ?? 0)
    }
    console.log("[MobileWebAuthn] Added authenticatorData at indices 131-167")

    // Add client_data_json_len at index 168
    baseWitness[CLIENT_DATA_JSON_LEN_INDEX] = new Fr(clientDataJSONBytes.length)
    console.log("[MobileWebAuthn] Added clientDataJSON length at index 168")

    // Add client_data_json at indices 169+ (up to 256 bytes)
    for (let i = 0; i < clientDataJSONBytes.length; i++) {
      baseWitness[CLIENT_DATA_JSON_INDEX + i] = new Fr(clientDataJSONBytes[i]!)
    }
    console.log("[MobileWebAuthn] Added clientDataJSON at indices 169+")

    // Pad to MAX_WITNESS_LEN
    const witness = padWitness(baseWitness)
    console.log("[MobileWebAuthn] Final witness length (after padding):", witness.length)
    console.log("[MobileWebAuthn] ═══════════════════════════════════════════")

    return new AuthWitness(messageHash, witness)
  }
}
