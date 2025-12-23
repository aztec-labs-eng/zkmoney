import { assert } from "ts-essentials"
import { Fr } from "@aztec/aztec.js/fields"
import { padWitness, AUTH_TYPE, padDeploymentArgs } from "../../utils/index.js"
import { ObsidionAuthenticatorBase, SIGNATURE_INDEX } from "./ObsidionAuthenticatorBase.js"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"
import { Ecdsa } from "@aztec/foundation/crypto/ecdsa"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AuthWitness } from "@aztec/stdlib/auth-witness"

export class EcdsaKAuthenticator extends ObsidionAuthenticatorBase {
  constructor(address: AztecAddress, private authKey: Buffer) {
    super(address)
    console.log("EcdsaKAuthenticator constructor: ", authKey)
  }

  getAuthKey(): Buffer {
    assert(this.authKey, "Auth key is not set")
    return this.authKey
  }

  getAuthType(): AUTH_TYPE {
    return AUTH_TYPE.ECDSA_K256
  }

  async getPubkeys(): Promise<Buffer> {
    return await new Ecdsa().computePublicKey(this.getAuthKey())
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

  async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
    console.log("[ECDSA K256] createAuthWit...")
    console.log("messageHash: ", messageHash.toString())

    // Get base witness (indices 0-66)
    const baseWitness = await this.createAuthWitBase()

    // Create signature
    const signature = await new Ecdsa().constructSignature(messageHash.toBuffer(), this.authKey)

    // Add signature at indices 67-130 (64 bytes)
    const signatureBytes = [...signature.r, ...signature.s]
    for (let i = 0; i < 64; i++) {
      baseWitness[SIGNATURE_INDEX + i] = new Fr(signatureBytes[i]!)
    }

    // Pad to MAX_WITNESS_LEN
    const witness = padWitness(baseWitness)

    return new AuthWitness(messageHash, witness)
  }
}
