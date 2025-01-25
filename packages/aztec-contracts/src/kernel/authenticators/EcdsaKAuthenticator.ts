import { AuthWitness } from "@aztec/circuit-types"
import { Ecdsa } from "@aztec/circuits.js/barretenberg"
import { Fr } from "@aztec/foundation/fields"
import { AztecAddress } from "@aztec/circuits.js"
import { padDeploymentArgs, padWitness, Witness } from "../utils/padder.js"
import { KernelAuthenticatorInterface } from "./interfaces.js"
import { AUTH_ACTION_TYPE, AUTH_TYPE } from "../utils/constants.js"

export class EcdsaKAuthenticator implements KernelAuthenticatorInterface {
  private currentAuthActionType: AUTH_ACTION_TYPE = AUTH_ACTION_TYPE.NULL
  private pendingAuthKey: Buffer | null = null
  constructor(private address: AztecAddress, private authKey: Buffer) {}

  getAddress(): AztecAddress {
    return this.address
  }

  getAuthKey(): Buffer {
    return this.authKey
  }

  getAuthType() {
    return AUTH_TYPE.ECDSA_K256
  }

  getDeploymentArgs() {
    if (!this.authKey) {
      throw new Error("Auth key is not set")
    }
    const signingPublicKey = new Ecdsa().computePublicKey(this.authKey)
    return [this.address, padDeploymentArgs(signingPublicKey)]
  }

  createAuthWit(messageHash: Fr): Promise<AuthWitness> {
    console.log("[ECDSA K256] createAuthWit...")
    console.log("messageHash: ", messageHash.toString())

    let witness: Witness = []

    if (this.currentAuthActionType === AUTH_ACTION_TYPE.ROTATE) {
      console.log("rotating...")
      if (!this.pendingAuthKey) {
        throw new Error("Pending signing private key is not set")
      }

      const newKey = new Ecdsa().computePublicKey(this.pendingAuthKey)
      witness = padWitness([
        new Fr(AUTH_ACTION_TYPE.ROTATE),
        this.address.toField(),
        ...this.createSignature(messageHash),
        ...newKey,
      ])

      this.setAuthActionType(AUTH_ACTION_TYPE.NULL)
      this.authKey = this.pendingAuthKey
      this.pendingAuthKey = null
    } else if (this.currentAuthActionType === AUTH_ACTION_TYPE.UNINSTALL) {
      console.log("uninstalling...")

      witness = padWitness([
        new Fr(AUTH_ACTION_TYPE.UNINSTALL),
        this.address.toField(),
        ...this.createSignature(messageHash),
      ])

      this.setAuthActionType(AUTH_ACTION_TYPE.NULL)
      this.authKey = Buffer.from("")
    } else if (this.currentAuthActionType === AUTH_ACTION_TYPE.NULL) {
      witness = padWitness([
        new Fr(AUTH_ACTION_TYPE.NULL),
        this.address.toField(),
        ...this.createSignature(messageHash),
      ])
    } else {
      throw new Error("Invalid auth action type")
    }

    return Promise.resolve(new AuthWitness(messageHash, witness))
  }

  setAuthActionType(authActionType: AUTH_ACTION_TYPE) {
    this.currentAuthActionType = authActionType
  }

  setPendingAuthKey(pendingAuthKey: Buffer) {
    this.pendingAuthKey = pendingAuthKey
  }

  private createSignature(messageHash: Fr) {
    const signature = new Ecdsa().constructSignature(messageHash.toBuffer(), this.authKey)
    return [...signature.r, ...signature.s]
  }
}
