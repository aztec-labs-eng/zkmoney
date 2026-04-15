import { assert } from "ts-essentials"
import { Fr } from "@aztec/aztec.js/fields"
import { padWitness, AUTH_TYPE, padDeploymentArgs } from "../../utils/index.js"
import { ObsidionAuthenticatorBase, SIGNATURE_INDEX } from "./ObsidionAuthenticatorBase.js"
import { Ecdsa } from "@aztec/foundation/crypto/ecdsa"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AuthWitness } from "@aztec/stdlib/auth-witness"

export class EcdsaKAuthenticator extends ObsidionAuthenticatorBase {
  constructor(address: AztecAddress, private authKey: Buffer) {
    super(address)
  }

  getAuthKey(): Buffer {
    assert(this.authKey, "Auth key is not set")
    return this.authKey
  }

  getAuthType(): AUTH_TYPE {
    return AUTH_TYPE.ECDSA_K256
  }

  async getPubkeys(): Promise<[Buffer<ArrayBufferLike>, Buffer<ArrayBufferLike>]> {
    const publicKey = await new Ecdsa().computePublicKey(this.getAuthKey())
    return [publicKey.subarray(0, 32), publicKey.subarray(32, 64)]
  }

  async getInstallKeys(): Promise<Fr[]> {
    const signingPublicKey = await new Ecdsa().computePublicKey(this.getAuthKey())
    return padDeploymentArgs(signingPublicKey)
  }

  /**
   * Get the salt for address derivation.
   * After nuke-lazy: returns constant Fr(1n).
   * Salt is no longer derived from authenticator + pubkey.
   */
  async getSalt(): Promise<Fr> {
    return new Fr(1n)
  }

  async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
    console.log("[ECDSA K256] createAuthWit...")
    console.log("messageHash: ", messageHash.toString())

    // Get base witness (indices 0-1)
    const baseWitness = await this.createAuthWitBase()

    // Create signature
    const signature = await new Ecdsa().constructSignature(messageHash.toBuffer(), this.authKey)

    // Add signature at indices 2-65 (64 bytes)
    const signatureBytes = [...signature.r, ...signature.s]
    for (let i = 0; i < 64; i++) {
      baseWitness[SIGNATURE_INDEX + i] = new Fr(signatureBytes[i]!)
    }

    // Pad to MAX_WITNESS_LEN
    const witness = padWitness(baseWitness)

    return new AuthWitness(messageHash, witness)
  }
}
