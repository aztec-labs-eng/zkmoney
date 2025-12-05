import { NativeModules, Platform } from "react-native"
import type { ISecureEnclaveModule, P256PublicKey, P256Signature } from "./types.js"

const LINKING_ERROR =
  `The package '@obsidion/react-native-p256' doesn't seem to be linked. Make sure: \n\n` +
  Platform.select({ ios: "- You have run 'pod install'\n", default: "" }) +
  "- You rebuilt the app after installing the package\n" +
  "- You are not using Expo Go (this package requires a custom dev client)"

/**
 * Native module proxy that throws helpful error if not linked
 */
const SecureEnclaveModule: ISecureEnclaveModule = NativeModules.SecureEnclaveP256Module
  ? NativeModules.SecureEnclaveP256Module
  : new Proxy(
      {},
      {
        get() {
          throw new Error(LINKING_ERROR)
        },
      },
    )

/**
 * DER prefix for P-256 public keys (SubjectPublicKeyInfo format)
 * This prefix identifies the key as a P-256 EC public key
 */
const DER_PREFIX = "3059301306072a8648ce3d020106082a8648ce3d03010703420004"

/**
 * Check if a public key hex string is in DER format
 */
function isDERPubKey(pubKeyHex: string): boolean {
  return pubKeyHex.startsWith(DER_PREFIX) && pubKeyHex.length === DER_PREFIX.length + 128
}

/**
 * Parse DER-encoded public key to extract X and Y coordinates
 */
function parseDERPublicKey(pubKeyHex: string): P256PublicKey {
  if (!isDERPubKey(pubKeyHex)) {
    throw new Error("Invalid DER public key format")
  }

  const rawKey = pubKeyHex.substring(DER_PREFIX.length)
  if (rawKey.length !== 128) {
    throw new Error("Invalid public key length")
  }

  return {
    publicKeyX: rawKey.substring(0, 64),
    publicKeyY: rawKey.substring(64),
  }
}

/**
 * Convert hex string to Uint8Array
 */
export function hexToBytes(hex: string): Uint8Array {
  let formattedHex = hex
  if (formattedHex.startsWith("0x")) {
    formattedHex = formattedHex.slice(2)
  }
  const bytes = new Uint8Array(formattedHex.length / 2)
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(formattedHex.substring(i * 2, i * 2 + 2), 16)
  }
  return bytes
}

/**
 * Convert Uint8Array to hex string
 */
export function bytesToHex(bytes: Uint8Array | number[]): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
}

/**
 * Secure Enclave API for P256 key management and signing
 *
 * Uses iOS CryptoKit's SecureEnclave.P256.Signing.PrivateKey for
 * hardware-backed key storage with biometric protection.
 */
export const SecureEnclave = {
  /**
   * Create a new P256 key pair in the Secure Enclave
   * @param alias - Unique identifier for the key pair
   * @returns Public key coordinates (X, Y) as hex strings
   */
  async createKeyPair(alias: string): Promise<P256PublicKey> {
    if (Platform.OS !== "ios") {
      throw new Error("SecureEnclave is only available on iOS")
    }

    const result = await SecureEnclaveModule.createKeyPair(alias)

    // Native module returns DER-encoded public key
    if (typeof result === "object" && "publicKey" in result) {
      return parseDERPublicKey((result as { publicKey: string }).publicKey)
    }

    return result
  },

  /**
   * Fetch the public key for an existing key pair
   * @param alias - Key pair identifier
   * @returns Public key coordinates (X, Y) as hex strings
   */
  async fetchPublicKey(alias: string): Promise<P256PublicKey> {
    if (Platform.OS !== "ios") {
      throw new Error("SecureEnclave is only available on iOS")
    }

    const result = await SecureEnclaveModule.fetchPublicKey(alias)

    // Native module returns DER-encoded public key
    if (typeof result === "object" && "publicKey" in result) {
      return parseDERPublicKey((result as { publicKey: string }).publicKey)
    }

    return result
  },

  /**
   * Delete a key pair from the Secure Enclave
   * @param alias - Key pair identifier
   * @returns true if deletion was successful
   */
  async deleteKeyPair(alias: string): Promise<boolean> {
    if (Platform.OS !== "ios") {
      throw new Error("SecureEnclave is only available on iOS")
    }

    return SecureEnclaveModule.deleteKeyPair(alias)
  },

  /**
   * Sign a message using the Secure Enclave
   *
   * The native module uses CryptoKit which internally:
   * 1. Hashes the message with SHA256
   * 2. Signs with ECDSA P-256
   *
   * @param alias - Key pair identifier
   * @param messageHex - Message to sign as hex string (with or without 0x prefix)
   * @returns Signature (r, s) as hex strings, normalized to low-S form
   */
  async sign(alias: string, messageHex: string): Promise<P256Signature> {
    if (Platform.OS !== "ios") {
      throw new Error("SecureEnclave is only available on iOS")
    }

    // Remove 0x prefix if present
    const cleanHex = messageHex.startsWith("0x") ? messageHex.slice(2) : messageHex

    const result = await SecureEnclaveModule.sign(alias, cleanHex)
    return result
  },

  /**
   * Check if a key pair exists for the given alias
   * @param alias - Key pair identifier
   * @returns true if key exists
   */
  async hasKey(alias: string): Promise<boolean> {
    if (Platform.OS !== "ios") {
      return false
    }

    return SecureEnclaveModule.hasKey(alias)
  },
}

export type { ISecureEnclaveModule, P256PublicKey, P256Signature }
