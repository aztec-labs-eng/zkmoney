import { assert } from "ts-essentials"
import { Fr } from "@aztec/aztec.js/fields"
import { padWitness, AUTH_TYPE, padDeploymentArgs } from "../../utils/index.js"
import { ObsidionAuthenticatorBase, SIGNATURE_INDEX } from "./ObsidionAuthenticatorBase.js"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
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
export class EcdsaRAuthenticator extends ObsidionAuthenticatorBase {
  constructor(
    address: AztecAddress,
    private publicKey: EcdsaR256PublicKey,
    private signer: IEcdsaR256Signer,
    private keyAlias: string,
  ) {
    super(address)
    console.log("EcdsaR256Authenticator constructor")
  }

  getAuthKey(): EcdsaR256PublicKey {
    assert(this.publicKey, "Public key is not set")
    return this.publicKey
  }

  getAuthType(): AUTH_TYPE {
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

  async getSalt(): Promise<Fr> {
    const signingPublicKey = await this.getPubkeys()
    const args = [this.address.toField(), ...signingPublicKey]
    const saltHash = await poseidon2HashWithSeparator(args, 83657684)
    return saltHash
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
      // Get base witness (indices 0-66)
      const baseWitness = await this.createAuthWitBase()

      // Sign using external signer (Secure Enclave)
      console.log("[ECDSA R256] Calling signer.sign()...")
      const signature = await this.signer.sign(this.keyAlias, messageHash.toString())
      console.log("[ECDSA R256] ✅ signer.sign() returned")
      console.log("[ECDSA R256] signature.r:", signature.r?.substring(0, 16) + "...")
      console.log("[ECDSA R256] signature.s:", signature.s?.substring(0, 16) + "...")

      // Convert signature to bytes
      const rBytes = Buffer.from(signature.r, "hex")
      const sBytes = Buffer.from(signature.s, "hex")
      console.log("[ECDSA R256] rBytes length:", rBytes.length)
      console.log("[ECDSA R256] sBytes length:", sBytes.length)

      // Add signature at indices 67-130 (64 bytes)
      const signatureBytes = [...rBytes, ...sBytes]
      for (let i = 0; i < 64; i++) {
        baseWitness[SIGNATURE_INDEX + i] = new Fr(signatureBytes[i]!)
      }

      // Pad to MAX_WITNESS_LEN
      const witness = padWitness(baseWitness)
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
}
