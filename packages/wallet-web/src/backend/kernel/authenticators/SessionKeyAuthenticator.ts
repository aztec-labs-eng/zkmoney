import { AuthWitness } from "@aztec/circuit-types"
import { Ecdsa, Schnorr, SchnorrSignature } from "@aztec/circuits.js/barretenberg"
import { Fr, GrumpkinScalar } from "@aztec/foundation/fields"
import { AztecAddress } from "@aztec/circuits.js"
import { padDeploymentArgs, padWitness } from "../utils/padder.js"
import { KernelAuthenticatorInterface } from "./interfaces.js"
import { SIGN_KEY_TYPE } from "src/backend/services/AccountStorage.js"
import { IS_INIT_FLAG } from "../utils/constants.js"

export type SessionKey = {
  target: AztecAddress
  key: GrumpkinScalar
  selector: Fr
}

export class SessionKeyAuthenticator implements KernelAuthenticatorInterface {
  constructor(private address: AztecAddress, private sessionKey: SessionKey) {}

  getAddress(): AztecAddress {
    return this.address
  }

  getSigningPrivateKey(): GrumpkinScalar {
    return this.sessionKey.key
  }

  getSigningType() {
    return SIGN_KEY_TYPE.SESSION_KEY
  }

  getInitParams() {
    const signingPublicKey = new Schnorr().computePublicKey(this.sessionKey.key)

    const sessionKeyArray = [
      this.sessionKey.target.toField(),
      signingPublicKey.x,
      signingPublicKey.y,
      this.sessionKey.selector,
    ]

    return padDeploymentArgs(sessionKeyArray)
  }

  createAuthWit(messageHash: Fr): Promise<AuthWitness> {
    console.log("[Session Key] createAuthWit...")
    console.log("messageHash: ", messageHash.toString())
    const signature = new Schnorr()
      .constructSignature(messageHash.toBuffer(), this.sessionKey.key)
      .toBuffer()

    const witness = padWitness([
      new Fr(IS_INIT_FLAG.NOT_INIT),
      this.address.toField(),
      ...signature,
    ])

    return Promise.resolve(new AuthWitness(messageHash, witness))
  }

  getIsWithAppPayload() {
    return true
  }
}
