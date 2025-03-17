import { AuthWitness } from "@aztec/circuit-types"
import { Fr } from "@aztec/foundation/fields"
import { AztecAddress } from "@aztec/circuits.js"
import { AUTH_TYPE, padDeploymentArgs, padWitness } from "../utils/index.js"
import { KernelAuthenticatorInterface } from "./interfaces.js"
import { KernelAccountWalletWithKey } from "../KernelAccountWalletWithKey.js"
import { assert } from "ts-essentials"

export class DevAuthenticator implements KernelAuthenticatorInterface {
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

  async getDeploymentArgs() {
    return [this.address, padDeploymentArgs([])]
  }

  async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
    console.log("[DEV] createAuthWit...")
    return Promise.resolve(new AuthWitness(messageHash, padWitness([this.address.toField()])))
  }

  async rotate(wallet: KernelAccountWalletWithKey, newAuthKey: Buffer) {
    throw new Error("DevAuthenticator does not support rotation")
  }

  uninstall() {
    throw new Error("DevAuthenticator does not support uninstall")
  }
}
