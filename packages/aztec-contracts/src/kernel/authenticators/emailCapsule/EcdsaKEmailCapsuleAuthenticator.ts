import { AztecAddress, Fr } from "@aztec/circuits.js"
import { AuthWitness, TxStatus } from "@aztec/circuit-types"
import { JwtInput } from "../../../email/emailRegistrytest.js"
import { BaseEmailCapsuleAuthenticator } from "./BaseEmailCapsuleAuthenticator.js"
import { Ecdsa } from "@aztec/circuits.js/barretenberg"
import { padDeploymentArgs, padWitness, AUTH_TYPE } from "../../utils/index.js"
import { KernelAccountWalletWithKey } from "../../KernelAccountWalletWithKey.js"
import { assert } from "ts-essentials"
import { EcdsaK256ModuleContract } from "../../../artifacts/EcdsaK256Module.js"

// Define a type for the global capsules
declare global {
  interface Window {
    capsules?: Array<Fr[]>
  }
  var capsules: Array<Fr[]> | undefined
}

export class EcdsaKEmailCapsuleAuthenticator extends BaseEmailCapsuleAuthenticator {
  private emailRegistryAddress?: AztecAddress
  private jwtData?: JwtInput

  constructor(address: AztecAddress, private authKey: Buffer, addingEmail: boolean = false) {
    super(address, addingEmail)
  }

  getAuthKey(): Buffer {
    assert(this.authKey, "Auth key is not set")
    return this.authKey
  }

  getAuthType() {
    return AUTH_TYPE.ECDSA_K256
  }

  async getDeploymentArgs(): Promise<[AztecAddress, Fr[], boolean]> {
    const signingPublicKey = await new Ecdsa().computePublicKey(this.getAuthKey())

    // If we're adding email and have the necessary data, prepare the capsules
    if (this.addingEmail && this.emailRegistryAddress && this.jwtData) {
      // Convert JWT input to array of field elements for the capsule
      const jwtCapsule = Object.values(this.jwtData).flatMap((value) => {
        if (Array.isArray(value)) {
          return value
        } else if (typeof value === "string") {
          return [BigInt(value)]
        } else {
          return [value]
        }
      })

      // Initialize the global capsules array if it doesn't exist
      if (typeof globalThis.capsules === "undefined") {
        globalThis.capsules = []
      }

      // Add the capsules to the global capsule store
      globalThis.capsules = [
        [this.emailRegistryAddress.toField()], // First capsule with registry address
        jwtCapsule, // Second capsule with JWT data
      ]

      console.log("Capsules prepared:", globalThis.capsules.length)
    }

    return [this.getAddress(), padDeploymentArgs(signingPublicKey), this.addingEmail]
  }

  async addCapsuleData(
    wallet: any,
    emailRegistryAddress: AztecAddress,
    jwt: JwtInput,
  ): Promise<void> {
    // Store the data for later use in getDeploymentArgs
    this.emailRegistryAddress = emailRegistryAddress
    this.jwtData = jwt

    // Set adding email flag to true
    this.addingEmail = true

    // Convert JWT input to array of field elements
    const jwtCapsule = Object.values(jwt).flatMap((value) => {
      if (Array.isArray(value)) {
        return value
      } else if (typeof value === "string") {
        return [BigInt(value)]
      } else {
        return [value]
      }
    })

    // Initialize the global capsules array if it doesn't exist
    if (typeof globalThis.capsules === "undefined") {
      globalThis.capsules = []
    }

    // Add the capsules to the global capsule store
    globalThis.capsules = [
      [emailRegistryAddress.toField()], // First capsule with registry address
      jwtCapsule, // Second capsule with JWT data
    ]

    console.log("Capsules added to global store:", globalThis.capsules.length)
    // try {
    //   // Add capsules to the wallet
    //   await wallet.addCapsule([emailRegistryAddress.toField()])
    //   await wallet.addCapsule(jwtCapsule)

    //   console.log("Capsules added directly to wallet")
    // } catch (error) {
    //   console.error("Error adding capsules to wallet:", error)
    // }
  }

  async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
    console.log("[ECDSA K256 Email Capsule] createAuthWit...")
    console.log("messageHash: ", messageHash.toString())

    const signature = await new Ecdsa().constructSignature(messageHash.toBuffer(), this.authKey)
    const witness = padWitness([this.address.toField(), ...signature.r, ...signature.s])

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
