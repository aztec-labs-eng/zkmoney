import { assert } from "ts-essentials"
import { AuthWitness, AztecAddress, AztecNode } from "@aztec/aztec.js"
import { Fr } from "@aztec/foundation/fields"
import { AUTH_TYPE, padWitness } from "../../utils/index.js"
import { ObsidionAuthenticatorInterface } from "./interfaces.js"

export class DevAuthenticator implements ObsidionAuthenticatorInterface {
  constructor(private address: AztecAddress, private authKey: Buffer) {}

  getAddress(): AztecAddress {
    return this.address
  }

  getAuthKey(): Buffer {
    assert(this.authKey, "Auth key is not set")
    return this.authKey
  }

  getAuthType() {
    return AUTH_TYPE.DEV
  }

  async getPubkeys(): Promise<Buffer> {
    return Buffer.from([])
  }

  async getInstallKeys(): Promise<Fr[]> {
    return []
  }

  async getSalt() {
    return Fr.ONE
  }

  public async getIsInitialPubkeys(aztecNode: AztecNode, args: Fr[]) {
    return true
  }

  async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
    console.log("[DEV] createAuthWit...")
    return Promise.resolve(new AuthWitness(messageHash, padWitness([0, this.address.toField()])))
  }

  rotate(newAuthKey: Buffer) {
    throw new Error("DevAuthenticator does not support rotation")
  }

  uninstall() {
    throw new Error("DevAuthenticator does not support uninstall")
  }
}
