import { AuthWitness } from "@aztec/circuit-types"
import { Ecdsa } from "@aztec/circuits.js/barretenberg"
import { Fr } from "@aztec/foundation/fields"
import { AztecAddress } from "@aztec/circuits.js"
import { padDeploymentArgs, padWitness, Witness } from "../utils/padder.js"
import { KernelAuthenticatorInterface } from "./interfaces.js"
import { AuthType, SIGN_KEY_TYPE } from "../utils/constants.js"

export class EcdsaKAuthenticator implements KernelAuthenticatorInterface {
  // private isRotate: boolean = false
  // private isUninstall: boolean = false
  private currentAuthType: AuthType = AuthType.NULL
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

  // getInstallParams() {
  //   const signingPublicKey = new Ecdsa().computePublicKey(this.signingPrivateKey)
  //   return padDeploymentArgs(signingPublicKey)
  // }

  getDeploymentArgs() {
    const signingPublicKey = new Ecdsa().computePublicKey(this.signingPrivateKey)
    return [this.address, padDeploymentArgs(signingPublicKey)]
  }

  createAuthWit(messageHash: Fr): Promise<AuthWitness> {
    console.log("[ECDSA K256] createAuthWit...")
    console.log("messageHash: ", messageHash.toString())

    let witness: Witness = []

    if (this.currentAuthType === AuthType.ROTATE) {
      console.log("rotating...")
      if (!this.pendingSigningPrivateKey) {
        throw new Error("Pending signing private key is not set")
      }

      const newKey = new Ecdsa().computePublicKey(this.pendingSigningPrivateKey)
      witness = padWitness([
        new Fr(AuthType.ROTATE),
        this.address.toField(),
        ...this.createSignature(messageHash),
        ...newKey,
      ])

      // this.finalizeRotate(this.pendingSigningPrivateKey)
      this.switchAuthType(AuthType.NULL)
      this.signingPrivateKey = this.pendingSigningPrivateKey
      this.pendingSigningPrivateKey = null
    } else if (this.currentAuthType === AuthType.UNINSTALL) {
      console.log("uninstalling...")

      witness = padWitness([
        new Fr(AuthType.UNINSTALL),
        this.address.toField(),
        ...this.createSignature(messageHash),
      ])

      this.switchAuthType(AuthType.NULL)
      this.signingPrivateKey = Buffer.from("0x00")
    } else {
      witness = padWitness([
        new Fr(AuthType.NULL),
        this.address.toField(),
        ...this.createSignature(messageHash),
      ])
    }

    return Promise.resolve(new AuthWitness(messageHash, witness))
  }

  switchAuthType(authType: AuthType) {
    this.currentAuthType = authType
  }

  setPendingSigningPrivateKey(pendingSigningPrivateKey: Buffer) {
    this.pendingSigningPrivateKey = pendingSigningPrivateKey
  }

  private createSignature(messageHash: Fr) {
    const signature = new Ecdsa().constructSignature(messageHash.toBuffer(), this.signingPrivateKey)
    return [...signature.r, ...signature.s]
  }
}
