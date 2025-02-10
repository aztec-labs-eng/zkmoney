import { AuthWitness, TxStatus } from "@aztec/circuit-types"
import { Ecdsa } from "@aztec/circuits.js/barretenberg"
import { Fr } from "@aztec/foundation/fields"
import { AztecAddress } from "@aztec/circuits.js"
import { padDeploymentArgs, padWitness, Witness, AUTH_TYPE } from "../utils/index.js"
import { KernelAuthenticatorInterface } from "./interfaces.js"
import { EcdsaK256ModuleContract } from "../../artifacts/EcdsaK256Module.js"
import { KernelAccountWalletWithKey } from "../KernelAccountWalletWithKey.js"
import { assert } from "ts-essentials"

export class EcdsaKAuthenticator implements KernelAuthenticatorInterface {
  constructor(private address: AztecAddress, private authKey: Buffer) {}

  getAddress(): AztecAddress {
    return this.address
  }

  getAuthKey(): Buffer {
    assert(this.authKey, "Auth key is not set")
    return this.authKey
  }

  getAuthType() {
    return AUTH_TYPE.ECDSA_K256
  }

  async getDeploymentArgs() {
    const signingPublicKey = await new Ecdsa().computePublicKey(this.authKey)
    return [this.address, padDeploymentArgs(signingPublicKey)]
  }

  async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
    console.log("[ECDSA K256] createAuthWit...")
    console.log("messageHash: ", messageHash.toString())

    const signature = await new Ecdsa().constructSignature(messageHash.toBuffer(), this.authKey)
    const witness: Witness = padWitness([this.address.toField(), ...signature.r, ...signature.s])

    return Promise.resolve(new AuthWitness(messageHash, witness))
  }

  async rotate(wallet: KernelAccountWalletWithKey, newAuthKey: Buffer) {
    const signingPubKeys = await new Ecdsa().computePublicKey(newAuthKey)
    const signingPubKeysX = Array.from(signingPubKeys.subarray(0, 32), (byte) => BigInt(byte))
    const signingPubKeysY = Array.from(signingPubKeys.subarray(32, 64), (byte) => BigInt(byte))

    const ecdsaK256Module = await EcdsaK256ModuleContract.at(this.address, wallet)
    try {
      const tx = await ecdsaK256Module.methods
        .rotate(signingPubKeysX, signingPubKeysY)
        .send()
        .wait()
      console.log("Rotation tx: ", tx.txHash.toString())
      if (tx.status === TxStatus.SUCCESS) {
        this.authKey = newAuthKey
      } else {
        throw new Error("Rotation failed")
      }
    } catch (error) {
      console.error("Error rotating auth key: ", error)
    }
  }

  uninstall() {
    this.authKey = Buffer.from("")
  }
}
