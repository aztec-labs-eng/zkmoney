import { AuthWitness } from "@aztec/circuit-types"
import { Ecdsa } from "@aztec/circuits.js/barretenberg"
import { Fr } from "@aztec/foundation/fields"
import { AztecAddress } from "@aztec/circuits.js"
import { padDeploymentArgs, padWitness, Witness } from "../utils/padder.js"
import { KernelAuthenticatorInterface } from "./interfaces.js"
import { AuthType, SIGN_KEY_TYPE } from "../utils/constants.js"

export class EcdsaKAuthenticator implements KernelAuthenticatorInterface {
  private isRotate: boolean = false
  private pendingSigningPrivateKey: Buffer | null = null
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

  getInstallParams() {
    const signingPublicKey = new Ecdsa().computePublicKey(this.signingPrivateKey)
    return padDeploymentArgs(signingPublicKey)
  }

  createAuthWit(messageHash: Fr): Promise<AuthWitness> {
    console.log("[ECDSA K256] createAuthWit...")
    console.log("messageHash: ", messageHash.toString())

    let witness: Witness = []

    if (this.isRotate) {
      console.log("rotating...")
      if (!this.pendingSigningPrivateKey) {
        throw new Error("Pending signing private key is not set")
      }
      const signature = new Ecdsa().constructSignature(
        messageHash.toBuffer(),
        this.signingPrivateKey,
      )
      const newKey = new Ecdsa().computePublicKey(this.pendingSigningPrivateKey)
      witness = padWitness([
        new Fr(AuthType.ROTATE),
        this.address.toField(),
        ...signature.r,
        ...signature.s,
        ...newKey,
      ])

      this.finalizeRotate(this.pendingSigningPrivateKey)
    } else {
      const signature = new Ecdsa().constructSignature(
        messageHash.toBuffer(),
        this.signingPrivateKey,
      )
      witness = padWitness([
        new Fr(AuthType.NULL),
        this.address.toField(),
        ...signature.r,
        ...signature.s,
      ])
    }

    return Promise.resolve(new AuthWitness(messageHash, witness))
  }

  prepareRotate(newSigningPrivateKey: any) {
    this.isRotate = true
    this.pendingSigningPrivateKey = newSigningPrivateKey
  }

  private finalizeRotate(pendingSigningPrivateKey: any) {
    this.isRotate = false
    this.signingPrivateKey = pendingSigningPrivateKey
  }
}
