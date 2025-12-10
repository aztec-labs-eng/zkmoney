import { Fr } from "@aztec/foundation/fields"
import { ObsidionAuthWitnessProviderInterface } from "./ObsidionAccountContractClass.js"
import { ObsidionAuthenticatorInterface } from "./authenticators/interfaces.js"
import { getSigOffset } from "./authenticators/utils.js"
import { AuthWitness } from "@aztec/stdlib/auth-witness"
import * as fs from "fs"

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

    // If accountClassId is set, we need to create a new auth witness for the deployment
    console.log("this.accountClassId: ", this.accountClassId?.toString())
    if (this.accountClassId) {
      authWitness.witness.unshift(Fr.ZERO)

      const signingPublicKey = await this.authenticator.getPubkeys()
      // Convert authKey Buffer to Fr array with length 64
      const authKeyFrArray: Fr[] = Array.from(signingPublicKey as Buffer).map(
        (byte) => new Fr(byte),
      )

      const sigOffset = getSigOffset(this.getAuthType())

      // Insert pubkey
      for (let i = 0; i < 64; i++) {
        authWitness.witness[sigOffset + i] = authKeyFrArray[i]!
      }

      // Insert classId
      authWitness.witness[sigOffset + 64] = this.accountClassId

      this.writeWitnessToFile(messageHash, authWitness.witness)
      // Create a new AuthWitness with the modified witness
      return Promise.resolve(new AuthWitness(messageHash, authWitness.witness))
    }

    authWitness.witness.unshift(Fr.ONE)

    // Debug: Write witness to JSON file for testing
    this.writeWitnessToFile(messageHash, authWitness.witness)

    return Promise.resolve(new AuthWitness(messageHash, authWitness.witness))
  }

  /**
   * Debug helper: Write witness to a JSON file for testing with Noir contracts
   */
  private writeWitnessToFile(messageHash: Fr, witness: Fr[]) {
    const witnessData = {
      messageHash: messageHash.toString(),
      witnessLength: witness.length,
      witness: witness.map((w) => w.toString()),
    }

    console.log(`[ObsidionAuthWitnessProvider] Witness length: ${witness.length}`)
    console.log(`[ObsidionAuthWitnessProvider] ===== WITNESS JSON START =====`)
    console.log(JSON.stringify(witnessData))
    console.log(`[ObsidionAuthWitnessProvider] ===== WITNESS JSON END =====`)

    // Try to write to file (only works in Node.js environment)
    try {
      const filename = `witness_debug_${Date.now()}.json`
      fs.writeFileSync(filename, JSON.stringify(witnessData, null, 2))
      console.log(`[ObsidionAuthWitnessProvider] Witness written to ${filename}`)
    } catch {
      // Silently fail in React Native/browser environment
    }
  }

  public setAuthenticator(authenticator: ObsidionAuthenticatorInterface) {
    this.authenticator = authenticator
  }
}
