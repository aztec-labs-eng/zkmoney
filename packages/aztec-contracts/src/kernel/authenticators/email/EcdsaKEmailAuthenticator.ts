import { AztecAddress, Fr } from "@aztec/circuits.js"
import { AuthWitness, TxStatus } from "@aztec/circuit-types"
import { JwtInput } from "../../../email/emailRegistrytest.js"
import { BaseEmailAuthenticator } from "./BaseEmailAuthenticator.js"
import { Ecdsa } from "@aztec/circuits.js/barretenberg"
import { padDeploymentArgs, padWitness, AUTH_TYPE } from "../../utils/index.js"
import { KernelAccountWalletWithKey } from "../../KernelAccountWalletWithKey.js"
import { assert } from "ts-essentials"
import { EcdsaK256ModuleContract } from "../../../artifacts/EcdsaK256Module.js"

export class EcdsaKEmailAuthenticator extends BaseEmailAuthenticator {
  constructor(
    address: AztecAddress,
    private authKey: Buffer,
    addingEmail: boolean = false,
    emailRegistryAddress?: AztecAddress,
    jwt?: JwtInput,
  ) {
    super(address, addingEmail, emailRegistryAddress, jwt)
  }

  getAuthKey(): Buffer {
    assert(this.authKey, "Auth key is not set")
    return this.authKey
  }

  getAuthType() {
    return AUTH_TYPE.ECDSA_K256
  }

  async getDeploymentArgs(): Promise<[AztecAddress, Fr[], boolean, AztecAddress, JwtInput]> {
    const signingPublicKey = await new Ecdsa().computePublicKey(this.getAuthKey())

    // Use default values if no JWT provided
    const jwt = this.jwt || {
      header_and_payload: { storage: [], len: 0 },
      payload_json: [],
      signature_limbs: Array(18).fill("0"),
      jwt_iat: 0,
      public_key_hash: "0x0",
      public_key_limbs: Array(18).fill("0"),
      public_key_redc_limbs: Array(18).fill("0"),
      jwt_nonce: Array(64).fill(0),
      email_bytes: new Uint8Array(64),
    }

    return [
      this.getAddress(),
      padDeploymentArgs(signingPublicKey),
      this.addingEmail,
      this.emailRegistryAddress || AztecAddress.ZERO,
      jwt,
    ]
  }

  async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
    console.log("[ECDSA K256 Email] createAuthWit...")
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
