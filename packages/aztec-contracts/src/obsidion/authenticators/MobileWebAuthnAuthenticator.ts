import { Fr } from "@aztec/foundation/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AztecNode } from "@aztec/aztec.js/node"
import { AuthWitness } from "@aztec/stdlib/auth-witness"
import { padDeploymentArgs, padWitness, AUTH_TYPE, Witness } from "../../utils/index.js"
import { toBytes, stringToHex } from "viem"
import { ObsidionAuthenticatorInterface } from "./interfaces.js"
import { assert } from "ts-essentials"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto"
import { getCurrentPubkeyIndex } from "./utils.js"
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

/**
 * MobileWebAuthnAuthenticator - WebAuthn authenticator for mobile platforms
 *
 * Unlike WebAuthnAuthenticator (browser), this does NOT use viem's toWebAuthnAccount
 * which relies on navigator.credentials.get(). Instead, it uses an injected signing
 * function that calls react-native-passkey on mobile.
 */
export class MobileWebAuthnAuthenticator implements ObsidionAuthenticatorInterface {
  private authKey: WebauthnData | null = null
  private isInitialPubkeys: boolean | undefined = undefined
  private signFunction: PasskeySignFunction

  constructor(
    private address: AztecAddress,
    credentialId: string,
    publicKey: Buffer,
    signFunction: PasskeySignFunction,
  ) {
    this.authKey = {
      credentialId,
      publicKey,
    }
    this.signFunction = signFunction
  }

  getAddress() {
    return this.address
  }

  getAuthKey(): WebauthnData {
    assert(this.authKey, "Auth key is not set")
    return this.authKey
  }

  getAuthType() {
    return AUTH_TYPE.WEB_AUTHN
  }

  async getPubkeys(): Promise<Buffer> {
    return this.getAuthKey().publicKey
  }

  async getInstallKeys(): Promise<Fr[]> {
    const signingPublicKey = await this.getPubkeys()
    return padDeploymentArgs(signingPublicKey)
  }

  async getSalt() {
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

  public async getIsInitialPubkeys(aztecNode: AztecNode, args: Fr[]) {
    if (this.isInitialPubkeys === true) {
      return this.isInitialPubkeys
    }

    this.isInitialPubkeys = await getCurrentPubkeyIndex(this.getAddress(), aztecNode, args)
    return this.isInitialPubkeys
  }

  /**
   * Create an auth witness by signing with the passkey.
   *
   * Uses the injected signFunction instead of viem's browser-based WebAuthn.
   */
  async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
    console.log("[MobileWebAuthn] ═══════════════════════════════════════════")
    console.log("[MobileWebAuthn] createAuthWit...")
    console.log("[MobileWebAuthn] messageHash:", messageHash.toString())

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

    // Calculate challengeIndex - add offset for '"challenge":"' prefix
    const challengeIndex = sig.webauthn.challengeIndex + `"challenge":"`.length
    console.log("[MobileWebAuthn] Calculated challengeIndex (with offset):", challengeIndex)

    // Convert signature to bytes
    console.log("[MobileWebAuthn] --- Converting to bytes ---")
    const signatureBytes = toBytes(sig.signature)
    console.log("[MobileWebAuthn] signatureBytes length:", signatureBytes.length)

    const clientDataJSONHex = stringToHex(sig.webauthn.clientDataJSON)
    console.log("[MobileWebAuthn] clientDataJSON as hex:", clientDataJSONHex.slice(0, 100) + "...")
    const clientDataJSONBytes = toBytes(clientDataJSONHex)
    console.log("[MobileWebAuthn] clientDataJSONBytes length:", clientDataJSONBytes.length)

    const authenticatorDataBytes = toBytes(sig.webauthn.authenticatorData)
    console.log("[MobileWebAuthn] authenticatorDataBytes length:", authenticatorDataBytes.length)

    const signature = {
      signature: Array.from(signatureBytes),
      clientDataJSON: Array.from(clientDataJSONBytes),
      authenticatorData: Array.from(authenticatorDataBytes),
      challengeIndex,
    }

    console.log("[MobileWebAuthn] --- Building witness ---")
    console.log("[MobileWebAuthn] signature.signature length:", signature.signature.length)
    console.log(
      "[MobileWebAuthn] signature.authenticatorData length:",
      signature.authenticatorData.length,
    )
    console.log(
      "[MobileWebAuthn] signature.clientDataJSON length:",
      signature.clientDataJSON.length,
    )
    console.log("[MobileWebAuthn] signature.challengeIndex:", signature.challengeIndex)

    const webauthnInput: Fr[] = []

    // Add signature bytes
    for (const value of signature.signature) {
      webauthnInput.push(new Fr(value))
    }
    console.log("[MobileWebAuthn] Added signature, webauthnInput length:", webauthnInput.length)

    // Add authenticator data bytes
    for (const value of signature.authenticatorData) {
      webauthnInput.push(new Fr(value))
    }
    console.log(
      "[MobileWebAuthn] Added authenticatorData, webauthnInput length:",
      webauthnInput.length,
    )

    // Add clientDataJSON length
    webauthnInput.push(new Fr(signature.clientDataJSON.length))
    console.log(
      "[MobileWebAuthn] Added clientDataJSON length, webauthnInput length:",
      webauthnInput.length,
    )

    // Add clientDataJSON bytes
    for (const value of signature.clientDataJSON) {
      webauthnInput.push(new Fr(value))
    }
    console.log(
      "[MobileWebAuthn] Added clientDataJSON, webauthnInput length:",
      webauthnInput.length,
    )

    // Create witness with address and webauthn input
    const witnessInput = [this.address.toField(), ...webauthnInput]
    console.log(
      "[MobileWebAuthn] Total witness input length (before padding):",
      witnessInput.length,
    )

    const witness: Witness = padWitness(witnessInput)
    console.log("[MobileWebAuthn] Final witness length (after padding):", witness.length)
    console.log("[MobileWebAuthn] ═══════════════════════════════════════════")

    return Promise.resolve(new AuthWitness(messageHash, witness))
  }

  rotate(newAuthKey: WebauthnData) {
    this.authKey = newAuthKey
  }

  uninstall() {
    this.authKey = null
  }
}
