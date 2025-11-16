import { assert } from "ts-essentials"
import { padWitness, Witness, AUTH_TYPE, padDeploymentArgs } from "../../utils/index.js"
import { ObsidionAuthenticatorInterface } from "./interfaces.js"
import { Ecdsa, poseidon2HashWithSeparator } from "@aztec/foundation/crypto"
import { getCurrentPubkeyIndex } from "./utils.js"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AztecNode } from "@aztec/stdlib/interfaces/client"
import { AuthWitness } from "@aztec/stdlib/auth-witness"
import { Fr } from "@aztec/aztec.js/fields"

export class EcdsaKAuthenticator implements ObsidionAuthenticatorInterface {
  private isInitialPubkeys: boolean | undefined = undefined

  constructor(private address: AztecAddress, private authKey: Buffer) {
    console.log("EcdsaKAuthenticator constructor: ", authKey)
  }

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

  async getPubkeys(): Promise<Buffer> {
    return await new Ecdsa().computePublicKey(this.getAuthKey())
  }

  async getInstallKeys(): Promise<Fr[]> {
    const signingPublicKey = await this.getPubkeys()
    return padDeploymentArgs(signingPublicKey)
  }

  async getSalt() {
    const signingPublicKey = await this.getPubkeys()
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

  async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
    console.log("[ECDSA K256] createAuthWit...")
    console.log("messageHash: ", messageHash.toString())

    const signature = await new Ecdsa().constructSignature(messageHash.toBuffer(), this.authKey)
    const witness: Witness = padWitness([this.address.toField(), ...signature.r, ...signature.s])

    return Promise.resolve(new AuthWitness(messageHash, witness))
  }

  rotate(newAuthKey: Buffer) {
    this.authKey = newAuthKey
  }

  uninstall() {
    this.authKey = Buffer.from("")
  }
}
