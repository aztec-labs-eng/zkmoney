import { AUTH_TYPE, padDeploymentArgs, padWitness } from "../../utils/index.js"
import { ObsidionAuthenticatorInterface } from "./interfaces.js"
import { ObsidionAccountWalletWithKey } from "../ObsidionAccountWalletWithKey.js"
import { assert } from "ts-essentials"
import { AuthWitness, AztecAddress } from "@aztec/aztec.js"
import { Fr } from "@aztec/foundation/fields"
import { ContractService } from "../../services/ContractService.js"

export class DevAuthenticator implements ObsidionAuthenticatorInterface {
  private contractService: ContractService | undefined

  constructor(private address: AztecAddress, private authKey: Buffer) {
    try {
      this.contractService = ContractService.getInstance()

      if (this.contractService) {
        this.contractService.registerContractWithName("devModule").catch((error) => {
          console.error("Error registering dev module contract:", error)
        })
      }
    } catch (error) {
      console.error("Error getting ContractService instance:", error)
    }
  }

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

  async getDeploymentFunctionAndArgs() {
    return {
      constructorName: "constructor_no_email",
      constructorArgs: [this.address.toField(), padDeploymentArgs([])],
    }
  }

  async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
    console.log("[DEV] createAuthWit...")
    return Promise.resolve(new AuthWitness(messageHash, padWitness([this.address.toField()])))
  }

  // async rotate(wallet: ObsidionAccountWalletWithKey, newAuthKey: Buffer) {
  //   throw new Error("DevAuthenticator does not support rotation")
  // }

  rotate(newAuthKey: Buffer) {
    throw new Error("DevAuthenticator does not support rotation")
  }

  uninstall() {
    throw new Error("DevAuthenticator does not support uninstall")
  }
}
