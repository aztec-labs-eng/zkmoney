import { AuthWitness } from "@aztec/circuit-types"
import { Ecdsa } from "@aztec/circuits.js/barretenberg"
import { Fr } from "@aztec/foundation/fields"
import { AztecAddress } from "@aztec/circuits.js"
import { padDeploymentArgs, padWitness } from "../utils/padder.js"
import { KernelAuthenticatorInterface } from "./interfaces.js"
import { IS_INIT_FLAG, SIGN_KEY_TYPE } from "../utils/constants.js"

export class EcdsaKAuthenticator implements KernelAuthenticatorInterface {
  constructor(private address: AztecAddress, private signingPrivateKey: Buffer) {}

  getAddress(): AztecAddress {
    return this.address
  }

  getSigningPrivateKey(): Buffer {
    return this.signingPrivateKey
  }

  getSigningType() {
    return SIGN_KEY_TYPE.ECDSA_K256
  }

  getInitParams() {
    const signingPublicKey = new Ecdsa().computePublicKey(this.signingPrivateKey)

    return padDeploymentArgs(signingPublicKey)
  }

  createAuthWit(messageHash: Fr): Promise<AuthWitness> {
    console.log("[ECDSA K256] createAuthWit...")
    console.log("messageHash: ", messageHash.toString())
    const signature = new Ecdsa().constructSignature(messageHash.toBuffer(), this.signingPrivateKey)

    const witness = padWitness([
      new Fr(IS_INIT_FLAG.NOT_INIT),
      this.address.toField(),
      ...signature.r,
      ...signature.s,
    ])
    return Promise.resolve(new AuthWitness(messageHash, witness))
  }

  getIsWithAppPayload() {
    return false
  }
}
