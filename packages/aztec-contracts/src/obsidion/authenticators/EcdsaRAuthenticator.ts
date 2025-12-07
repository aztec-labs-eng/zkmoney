import { assert } from "ts-essentials"
import { Fr } from "@aztec/foundation/fields"
import { padWitness, Witness, AUTH_TYPE, padDeploymentArgs } from "../../utils/index.js"
import { ObsidionAuthenticatorInterface } from "./interfaces.js"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto"
import { getCurrentPubkeyIndex } from "./utils.js"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AztecNode } from "@aztec/aztec.js/node"
import { AuthWitness } from "@aztec/stdlib/auth-witness"

/**
 * P256 public key data
 */
export type EcdsaR256PublicKey = {
  publicKeyX: string // hex string (32 bytes)
  publicKeyY: string // hex string (32 bytes)
}

/**
 * P256 signature data
 */
export type EcdsaR256Signature = {
  r: string // hex string (32 bytes)
  s: string // hex string (32 bytes)
}

/**
 * External signer interface for Secure Enclave integration
 */
export interface IEcdsaR256Signer {
  sign(alias: string, messageHex: string): Promise<EcdsaR256Signature>
}

/**
 * EcdsaR256Authenticator - ECDSA P-256 (secp256r1) authenticator
 *
 * Uses an external signer (e.g., iOS Secure Enclave via CryptoKit)
 * for signing operations. The private key never leaves the secure hardware.
 */
export class EcdsaRAuthenticator implements ObsidionAuthenticatorInterface {
  private isInitialPubkeys: boolean | undefined = undefined

  constructor(
    private moduleAddress: AztecAddress,
    private publicKey: EcdsaR256PublicKey,
    private signer: IEcdsaR256Signer,
    private keyAlias: string,
  ) {
    console.log("EcdsaR256Authenticator constructor")
  }

  getAddress(): AztecAddress {
    return this.moduleAddress
  }

  getAuthKey(): EcdsaR256PublicKey {
    assert(this.publicKey, "Public key is not set")
    return this.publicKey
  }

  getAuthType() {
    return AUTH_TYPE.ECDSA_R256
  }

  /**
   * Returns the 64-byte public key (X || Y)
   */
  async getPubkeys(): Promise<Buffer> {
    const pubKey = this.getAuthKey()
    const xBytes = Buffer.from(pubKey.publicKeyX, "hex")
    const yBytes = Buffer.from(pubKey.publicKeyY, "hex")
    return Buffer.concat([xBytes, yBytes])
  }

  async getInstallKeys(): Promise<Fr[]> {
    const signingPublicKey = await this.getPubkeys()
    return padDeploymentArgs(signingPublicKey)
  }

  async getSalt() {
    const signingPublicKey = await this.getPubkeys()
    const args = [this.moduleAddress.toField(), ...signingPublicKey]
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

  /**
   * Create an auth witness by signing the message hash
   *
   * The signing flow:
   * 1. Message hash (Fr) is converted to hex string
   * 2. Secure Enclave signs: SHA256(messageHash bytes) with ECDSA P-256
   * 3. Contract verifies: sha256(outer_hash.to_be_bytes()) with secp256r1
   */
  async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
    console.log("[ECDSA R256] ➡️ createAuthWit() called")
    console.log("[ECDSA R256] messageHash:", messageHash.toString())
    console.log("[ECDSA R256] keyAlias:", this.keyAlias)
    console.log("[ECDSA R256] signer:", this.signer ? "available" : "NOT available")

    try {
      // Sign using external signer (Secure Enclave)
      console.log("[ECDSA R256] Calling signer.sign()...")
      const signature = await this.signer.sign(this.keyAlias, messageHash.toString())
      console.log("[ECDSA R256] ✅ signer.sign() returned")
      console.log("[ECDSA R256] signature.r:", signature.r?.substring(0, 16) + "...")
      console.log("[ECDSA R256] signature.s:", signature.s?.substring(0, 16) + "...")

      // Convert signature to witness format
      const rBytes = Buffer.from(signature.r, "hex")
      const sBytes = Buffer.from(signature.s, "hex")
      console.log("[ECDSA R256] rBytes length:", rBytes.length)
      console.log("[ECDSA R256] sBytes length:", sBytes.length)

      // Witness format: [module_address, ...signature_r, ...signature_s]
      const signatureArray: Fr[] = []
      for (const byte of rBytes) {
        signatureArray.push(new Fr(byte))
      }
      for (const byte of sBytes) {
        signatureArray.push(new Fr(byte))
      }
      console.log("[ECDSA R256] signatureArray length:", signatureArray.length)

      const witness: Witness = padWitness([this.moduleAddress.toField(), ...signatureArray])
      console.log("[ECDSA R256] ✅ AuthWitness created")

      return new AuthWitness(messageHash, witness)
    } catch (error) {
      console.error("[ECDSA R256] ❌ createAuthWit failed:", error)
      if (error instanceof Error) {
        console.error("[ECDSA R256] Error name:", error.name)
        console.error("[ECDSA R256] Error message:", error.message)
        console.error("[ECDSA R256] Error stack:", error.stack)
      }
      throw error
    }
  }

  rotate(newPublicKey: EcdsaR256PublicKey) {
    this.publicKey = newPublicKey
  }

  uninstall() {
    this.publicKey = { publicKeyX: "", publicKeyY: "" }
  }
}
