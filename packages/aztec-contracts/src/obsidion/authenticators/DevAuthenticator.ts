import { assert } from "ts-essentials"
import { Fr } from "@aztec/foundation/fields"
import { AUTH_TYPE, padWitness } from "../../utils/index.js"
import { ObsidionAuthenticatorBase } from "./ObsidionAuthenticatorBase.js"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AuthWitness } from "@aztec/stdlib/auth-witness"

/**
 * DevAuthenticator - Simple authenticator for development/testing
 *
 * This authenticator doesn't perform real cryptographic operations.
 * It's only meant for development and testing purposes.
 */
export class DevAuthenticator extends ObsidionAuthenticatorBase {
  constructor(address: AztecAddress, private authKey: Buffer) {
    super(address)
  }

  getAuthKey(): Buffer {
    assert(this.authKey, "Auth key is not set")
    return this.authKey
  }

  getAuthType(): AUTH_TYPE {
    return AUTH_TYPE.DEV
  }

  async getPubkeys(): Promise<Buffer> {
    return Buffer.alloc(64)
  }

  async getInstallKeys(): Promise<Fr[]> {
    return []
  }

  async getSalt(): Promise<Fr> {
    return Fr.ONE
  }

  async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
    console.log("[DEV] createAuthWit...")

    // Get base witness (indices 0-66)
    const baseWitness = await this.createAuthWitBase()

    // Dev authenticator doesn't add a real signature - just pad and return
    const witness = padWitness(baseWitness)

    return new AuthWitness(messageHash, witness)
  }
}
