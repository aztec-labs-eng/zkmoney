import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AuthWitness } from "@aztec/stdlib/auth-witness"
import { padDeploymentArgs, padWitness, AUTH_TYPE } from "../../utils/index.js"
import * as viem from "viem"
import * as viemAa from "viem/account-abstraction"
import { ObsidionAuthenticatorBase, SIGNATURE_INDEX } from "./ObsidionAuthenticatorBase.js"
import { assert } from "ts-essentials"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"

export type WebauthnData = {
  credentialId: string
  publicKey: Buffer
}

// WebAuthn-specific witness layout indices
// Must match webauthn_authwit.nr layout!
// Layout: [0]: authmod_address, [1]: pubkey_index, [2-65]: signature,
//         [66-102]: authenticator_data, [103]: client_data_json_len, [104+]: client_data_json
const AUTHENTICATOR_DATA_INDEX = 66 // SIGNATURE_INDEX(2) + 64
const CLIENT_DATA_JSON_LEN_INDEX = 103 // 66 + 37
const CLIENT_DATA_JSON_INDEX = 104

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

  async getPubkeys(): Promise<[Buffer<ArrayBufferLike>, Buffer<ArrayBufferLike>]> {
    const publicKey = this.getAuthKey().publicKey
    return [publicKey.subarray(0, 32), publicKey.subarray(32, 64)]
  }

  async getInstallKeys(): Promise<Fr[]> {
    const signingPublicKey = this.getAuthKey().publicKey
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
   * Witness layout (matches WebauthnAuthWitness in Noir webauthn_authwit.nr):
   * [0]: authmod_address
   * [1]: pubkey_index
   * [2-65]: signature (64 bytes)
   * [66-102]: authenticator_data (37 bytes)
   * [103]: client_data_json_len
   * [104-359]: client_data_json (up to 256 bytes)
   */
  async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
    console.log("[WebAuthn] createAuthWit...")
    console.log("messageHash: ", messageHash.toString())

    // Get base witness (indices 0-1: authmod_address, pubkey_index)
    const baseWitness = await this.createAuthWitBase()

    const authKey = this.getAuthKey()

    const webauthnParams = {
      credential: {
        id: authKey.credentialId,
        publicKey: viem.stringToHex(authKey.publicKey.toString("hex")),
      },
    }

    console.log("webauthnParams: ", webauthnParams)
    console.log("authKey.credentialId: ", authKey.credentialId)
    console.log("authKey.publicKey: ", authKey.publicKey.toString("hex"))

    const webauthnAccount = viemAa.toWebAuthnAccount(webauthnParams)
    const sig = await webauthnAccount.sign({ hash: messageHash.toString() })
    console.log("sig", sig)

    // Convert to bytes
    const signatureBytes = Array.from(viem.toBytes(sig.signature))
    const authenticatorDataBytes = Array.from(viem.toBytes(sig.webauthn.authenticatorData))
    const clientDataJSONBytes = Array.from(
      viem.toBytes(viem.stringToHex(sig.webauthn.clientDataJSON)),
    )

    // Add signature at indices 2-65 (64 bytes)
    for (let i = 0; i < 64; i++) {
      baseWitness[SIGNATURE_INDEX + i] = new Fr(signatureBytes[i] ?? 0)
    }

    // Add authenticator_data at indices 66-102 (37 bytes)
    for (let i = 0; i < 37; i++) {
      baseWitness[AUTHENTICATOR_DATA_INDEX + i] = new Fr(authenticatorDataBytes[i] ?? 0)
    }

    // Add client_data_json_len at index 103
    baseWitness[CLIENT_DATA_JSON_LEN_INDEX] = new Fr(clientDataJSONBytes.length)

    // Add client_data_json at indices 104+ (up to 256 bytes)
    for (let i = 0; i < clientDataJSONBytes.length; i++) {
      baseWitness[CLIENT_DATA_JSON_INDEX + i] = new Fr(clientDataJSONBytes[i]!)
    }

    // Pad to MAX_WITNESS_LEN
    const witness = padWitness(baseWitness)

    console.log(
      "witness: ",
      witness.map((w) => w.toString()),
    )

    return new AuthWitness(messageHash, witness)
  }
}
