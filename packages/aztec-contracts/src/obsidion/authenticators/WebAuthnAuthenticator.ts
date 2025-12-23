import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AuthWitness } from "@aztec/stdlib/auth-witness"
import { padDeploymentArgs, padWitness, AUTH_TYPE, Witness } from "../../utils/index.js"
import * as viem from "viem"
import * as viemAa from "viem/account-abstraction"
import { ObsidionAuthenticatorBase } from "./ObsidionAuthenticatorBase.js"
import { assert } from "ts-essentials"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"

export type WebauthnData = {
  credentialId: string
  publicKey: Buffer
}

/**
 * WebAuthnAuthenticator - Browser-based WebAuthn/Passkey authenticator
 *
 * Uses viem's toWebAuthnAccount for browser-based WebAuthn signing.
 */
export class WebAuthnAuthenticator extends ObsidionAuthenticatorBase {
  private authKey: WebauthnData | null = null

  constructor(address: AztecAddress, credentialId: string, publicKey: Buffer) {
    super(address)
    this.authKey = {
      credentialId,
      publicKey,
    }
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
    const args = [this.address.toField(), ...signingPublicKey]
    const saltHash = await poseidon2HashWithSeparator(args, 83657684)
    return saltHash
  }

  /**
   * Create an auth witness using browser WebAuthn
   *
   * WebAuthn has a different witness format than ECDSA:
   * [address, ...signature, ...authenticatorData, clientDataJSONLength, ...clientDataJSON]
   */
  async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
    console.log("[WebAuthn] createAuthWit...")
    console.log("messageHash: ", messageHash.toString())

    const authKey = this.getAuthKey()

    const webauthnParams = {
      credential: {
        id: authKey.credentialId,
        publicKey: viem.stringToHex(authKey.publicKey.toString("hex")),
      },
    }

    const webauthnAccount = viemAa.toWebAuthnAccount(webauthnParams)
    const sig = await webauthnAccount.sign({ hash: messageHash.toString() })
    const challengeIndex = sig.webauthn.challengeIndex + `"challenge":"`.length
    console.log("sig", sig)

    const signature = {
      signature: Array.from(viem.toBytes(sig.signature)),
      clientDataJSON: Array.from(viem.toBytes(viem.stringToHex(sig.webauthn.clientDataJSON))),
      authenticatorData: Array.from(viem.toBytes(sig.webauthn.authenticatorData)),
      challengeIndex,
    }

    const webauthnInput: Fr[] = []

    for (const value of signature.signature) {
      webauthnInput.push(new Fr(value))
    }

    for (const value of signature.authenticatorData) {
      webauthnInput.push(new Fr(value))
    }

    webauthnInput.push(new Fr(signature.clientDataJSON.length))

    for (const value of signature.clientDataJSON) {
      webauthnInput.push(new Fr(value))
    }

    const witness: Witness = padWitness([this.address.toField(), ...webauthnInput])

    return new AuthWitness(messageHash, witness)
  }
}
