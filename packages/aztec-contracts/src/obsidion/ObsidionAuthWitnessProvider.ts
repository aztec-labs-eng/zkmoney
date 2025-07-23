import { Fr } from "@aztec/foundation/fields"
import { AuthWitness } from "@aztec/aztec.js"
import { Ecdsa } from "@aztec/foundation/crypto"
import { ObsidionAuthWitnessProviderInterface } from "./ObsidionAccountContractClass.js"
import { ObsidionAuthenticatorInterface } from "./authenticators/interfaces.js"
import { getSigOffset } from "./authenticators/utils.js"

export class ObsidionAuthWitnessProvider implements ObsidionAuthWitnessProviderInterface {
  // accountClassId acts as a flag to indicate that the witness is for a deployment
  constructor(private authenticator: ObsidionAuthenticatorInterface, private accountClassId?: Fr) {}

  getAddress() {
    return this.authenticator.getAddress()
  }

  getAuthType() {
    return this.authenticator.getAuthType()
  }

  getAuthenticator() {
    return this.authenticator
  }

  async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
    console.log("[ObsidionAuthWitnessProvider] createAuthWit...")

    let authWitness = await this.authenticator.createAuthWit(messageHash)
    authWitness.witness.pop()
    // console.log("[ObsidionAuthWitnessProvider] authWitness: ", authWitness.witness)

    // If accountClassId is set, we need to create a new auth witness for the deployment
    if (this.accountClassId) {
      authWitness.witness.unshift(Fr.ZERO)

      console.log("[ObsidionAuthWitnessProvider] accountClassId: ", this.accountClassId.toString())

      // TODO: shouldn't do this here. pubkey should be passed to this class
      // const authKey = this.authenticator.getAuthKey()
      // const signingPublicKey = await new Ecdsa().computePublicKey(authKey)
      // console.log("[ObsidionAuthWitnessProvider] signingPublicKey: ", signingPublicKey)

      const signingPublicKey = await this.authenticator.getPubkeys()
      // Convert authKey Buffer to Fr array with length 64
      const authKeyFrArray: Fr[] = Array.from(signingPublicKey as Buffer).map(
        (byte) => new Fr(byte),
      )
      console.log("[ObsidionAuthWitnessProvider] authKeyFrArray length: ", authKeyFrArray.length)

      const sigOffset = getSigOffset(this.getAuthType())

      // Insert pubkey
      for (let i = 0; i < 64; i++) {
        authWitness.witness[sigOffset + i] = authKeyFrArray[i]!
      }

      // Insert classId
      authWitness.witness[sigOffset + 64] = this.accountClassId
      console.log("[ObsidionAuthWitnessProvider] authWitness length: ", authWitness.witness.length)

      console.log(
        "authWitness in createAuthWit: ",
        authWitness.witness.map((w) => w.toString()),
      )

      // Create a new AuthWitness with the modified witness
      return Promise.resolve(new AuthWitness(messageHash, authWitness.witness))
    }

    authWitness.witness.unshift(Fr.ONE)
    return Promise.resolve(new AuthWitness(messageHash, authWitness.witness))
  }

  public setAuthenticator(authenticator: ObsidionAuthenticatorInterface) {
    this.authenticator = authenticator
  }
}
