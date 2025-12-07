import { Platform, NativeModules } from "react-native"
import type { P256PublicKey, P256Signature } from "./types.js"

const LOG_PREFIX = "[SecureEnclave]"

const LINKING_ERROR =
  `The package '@obsidion/react-native-p256' doesn't seem to be linked. Make sure: \n\n` +
  Platform.select({ ios: "- You have run 'pod install'\n", default: "" }) +
  "- You rebuilt the app after installing the package\n" +
  "- You are not using Expo Go (this package requires a custom dev client)"

// Initialize JSI module (like bb-rn pattern)
let jsiInstalled = false

console.log(`${LOG_PREFIX} 🚀 Module initialization starting...`)
console.log(`${LOG_PREFIX} Platform: ${Platform.OS}`)

try {
  console.log(`${LOG_PREFIX} Checking NativeModules.SecureEnclaveP256...`)
  const SecureEnclaveP256 = NativeModules.SecureEnclaveP256
  console.log(
    `${LOG_PREFIX} NativeModules.SecureEnclaveP256:`,
    SecureEnclaveP256 ? "found" : "NOT FOUND",
  )

  if (SecureEnclaveP256) {
    console.log(`${LOG_PREFIX} Calling install()...`)
    const result = SecureEnclaveP256.install()
    console.log(`${LOG_PREFIX} install() returned:`, result)
    jsiInstalled = result === true
    if (jsiInstalled) {
      console.log(`${LOG_PREFIX} ✅ JSI bindings installed successfully`)
      console.log(
        `${LOG_PREFIX} globalThis.__secureEnclave:`,
        (globalThis as any).__secureEnclave ? "available" : "NOT available",
      )
    } else {
      console.error(`${LOG_PREFIX} ❌ JSI install() returned false`)
    }
  } else {
    console.error(`${LOG_PREFIX} ❌ NativeModules.SecureEnclaveP256 not found`)
    console.log(`${LOG_PREFIX} Available NativeModules:`, Object.keys(NativeModules))
  }
} catch (error) {
  console.error(`${LOG_PREFIX} ❌ Error during JSI initialization:`, error)
  if (error instanceof Error) {
    console.error(`${LOG_PREFIX} Error name:`, error.name)
    console.error(`${LOG_PREFIX} Error message:`, error.message)
    console.error(`${LOG_PREFIX} Error stack:`, error.stack)
  }
}

// JSI bridge reference (installed on globalThis.__secureEnclave)
const jsi = (globalThis as any).__secureEnclave as
  | {
      createKeyPair(alias: string): Promise<{ publicKey: string }>
      fetchPublicKey(alias: string): Promise<{ publicKey: string }>
      deleteKeyPair(alias: string): Promise<boolean>
      sign(alias: string, messageHex: string): Promise<{ r: string; s: string }>
      hasKey(alias: string): Promise<boolean>
    }
  | undefined

/**
 * DER prefix for P-256 public keys (SubjectPublicKeyInfo format)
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
  console.log(`${LOG_PREFIX} parseDERPublicKey called`)
  console.log(`${LOG_PREFIX} pubKeyHex length:`, pubKeyHex?.length)
  console.log(`${LOG_PREFIX} pubKeyHex prefix:`, pubKeyHex?.substring(0, 20) + "...")

  if (!isDERPubKey(pubKeyHex)) {
    console.error(`${LOG_PREFIX} ❌ Invalid DER format`)
    console.error(`${LOG_PREFIX} Expected prefix:`, DER_PREFIX)
    console.error(`${LOG_PREFIX} Expected length:`, DER_PREFIX.length + 128)
    throw new Error("Invalid DER public key format")
  }

  const rawKey = pubKeyHex.substring(DER_PREFIX.length)
  if (rawKey.length !== 128) {
    console.error(`${LOG_PREFIX} ❌ Invalid raw key length:`, rawKey.length)
    throw new Error("Invalid public key length")
  }

  const result = {
    publicKeyX: rawKey.substring(0, 64),
    publicKeyY: rawKey.substring(64),
  }
  console.log(`${LOG_PREFIX} ✅ Parsed public key X:`, result.publicKeyX.substring(0, 16) + "...")
  console.log(`${LOG_PREFIX} ✅ Parsed public key Y:`, result.publicKeyY.substring(0, 16) + "...")

  return result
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
 * Ensure JSI is available, throw if not
 */
function ensureJSI(): NonNullable<typeof jsi> {
  console.log(`${LOG_PREFIX} ensureJSI() called`)
  console.log(`${LOG_PREFIX} jsiInstalled:`, jsiInstalled)
  console.log(`${LOG_PREFIX} jsi object:`, jsi ? "available" : "NOT available")

  if (jsi) {
    console.log(`${LOG_PREFIX} JSI methods available:`, Object.keys(jsi))
  }

  if (!jsi) {
    console.error(`${LOG_PREFIX} ❌ JSI not available, throwing LINKING_ERROR`)
    throw new Error(LINKING_ERROR)
  }
  return jsi
}

/**
 * Secure Enclave API for P256 key management and signing
 */
export const SecureEnclave = {
  /**
   * Create a new P256 key pair in the Secure Enclave
   */
  async createKeyPair(alias: string): Promise<P256PublicKey> {
    console.log(`${LOG_PREFIX} ➡️ createKeyPair() called with alias:`, alias)

    if (Platform.OS !== "ios") {
      console.error(`${LOG_PREFIX} ❌ Not iOS platform`)
      throw new Error("SecureEnclave is only available on iOS")
    }

    try {
      const secureEnclave = ensureJSI()
      console.log(`${LOG_PREFIX} Calling native createKeyPair...`)
      const result = await secureEnclave.createKeyPair(alias)
      console.log(
        `${LOG_PREFIX} Native createKeyPair returned:`,
        result ? "success" : "null/undefined",
      )
      console.log(
        `${LOG_PREFIX} result.publicKey:`,
        result?.publicKey ? `${result.publicKey.substring(0, 30)}...` : "missing",
      )

      const parsed = parseDERPublicKey(result.publicKey)
      console.log(`${LOG_PREFIX} ✅ createKeyPair completed successfully`)
      return parsed
    } catch (error) {
      console.error(`${LOG_PREFIX} ❌ createKeyPair failed:`, error)
      if (error instanceof Error) {
        console.error(`${LOG_PREFIX} Error name:`, error.name)
        console.error(`${LOG_PREFIX} Error message:`, error.message)
        console.error(`${LOG_PREFIX} Error stack:`, error.stack)
      }
      throw error
    }
  },

  /**
   * Fetch the public key for an existing key pair
   */
  async fetchPublicKey(alias: string): Promise<P256PublicKey> {
    console.log(`${LOG_PREFIX} ➡️ fetchPublicKey() called with alias:`, alias)

    if (Platform.OS !== "ios") {
      console.error(`${LOG_PREFIX} ❌ Not iOS platform`)
      throw new Error("SecureEnclave is only available on iOS")
    }

    try {
      const secureEnclave = ensureJSI()
      console.log(`${LOG_PREFIX} Calling native fetchPublicKey...`)
      const result = await secureEnclave.fetchPublicKey(alias)
      console.log(`${LOG_PREFIX} Native fetchPublicKey returned`)

      const parsed = parseDERPublicKey(result.publicKey)
      console.log(`${LOG_PREFIX} ✅ fetchPublicKey completed successfully`)
      return parsed
    } catch (error) {
      console.error(`${LOG_PREFIX} ❌ fetchPublicKey failed:`, error)
      if (error instanceof Error) {
        console.error(`${LOG_PREFIX} Error name:`, error.name)
        console.error(`${LOG_PREFIX} Error message:`, error.message)
      }
      throw error
    }
  },

  /**
   * Delete a key pair from the Secure Enclave
   */
  async deleteKeyPair(alias: string): Promise<boolean> {
    console.log(`${LOG_PREFIX} ➡️ deleteKeyPair() called with alias:`, alias)

    if (Platform.OS !== "ios") {
      console.error(`${LOG_PREFIX} ❌ Not iOS platform`)
      throw new Error("SecureEnclave is only available on iOS")
    }

    try {
      const secureEnclave = ensureJSI()
      console.log(`${LOG_PREFIX} Calling native deleteKeyPair...`)
      const result = await secureEnclave.deleteKeyPair(alias)
      console.log(`${LOG_PREFIX} ✅ deleteKeyPair returned:`, result)
      return result
    } catch (error) {
      console.error(`${LOG_PREFIX} ❌ deleteKeyPair failed:`, error)
      if (error instanceof Error) {
        console.error(`${LOG_PREFIX} Error name:`, error.name)
        console.error(`${LOG_PREFIX} Error message:`, error.message)
      }
      throw error
    }
  },

  /**
   * Sign a message using the Secure Enclave
   */
  async sign(alias: string, messageHex: string): Promise<P256Signature> {
    console.log(`${LOG_PREFIX} ➡️ sign() called with alias:`, alias)
    console.log(`${LOG_PREFIX} messageHex length:`, messageHex?.length)
    console.log(`${LOG_PREFIX} messageHex:`, messageHex?.substring(0, 20) + "...")

    if (Platform.OS !== "ios") {
      console.error(`${LOG_PREFIX} ❌ Not iOS platform`)
      throw new Error("SecureEnclave is only available on iOS")
    }

    const cleanHex = messageHex.startsWith("0x") ? messageHex.slice(2) : messageHex
    console.log(`${LOG_PREFIX} cleanHex length:`, cleanHex.length)

    try {
      const secureEnclave = ensureJSI()
      console.log(`${LOG_PREFIX} Calling native sign...`)
      const result = await secureEnclave.sign(alias, cleanHex)
      console.log(`${LOG_PREFIX} ✅ sign returned r:`, result?.r?.substring(0, 16) + "...")
      console.log(`${LOG_PREFIX} ✅ sign returned s:`, result?.s?.substring(0, 16) + "...")
      return result
    } catch (error) {
      console.error(`${LOG_PREFIX} ❌ sign failed:`, error)
      if (error instanceof Error) {
        console.error(`${LOG_PREFIX} Error name:`, error.name)
        console.error(`${LOG_PREFIX} Error message:`, error.message)
      }
      throw error
    }
  },

  /**
   * Check if a key pair exists for the given alias
   */
  async hasKey(alias: string): Promise<boolean> {
    console.log(`${LOG_PREFIX} ➡️ hasKey() called with alias:`, alias)

    if (Platform.OS !== "ios") {
      console.log(`${LOG_PREFIX} Not iOS, returning false`)
      return false
    }

    try {
      const secureEnclave = ensureJSI()
      console.log(`${LOG_PREFIX} Calling native hasKey...`)
      const result = await secureEnclave.hasKey(alias)
      console.log(`${LOG_PREFIX} ✅ hasKey returned:`, result)
      return result
    } catch (error) {
      console.error(`${LOG_PREFIX} ❌ hasKey failed:`, error)
      if (error instanceof Error) {
        console.error(`${LOG_PREFIX} Error name:`, error.name)
        console.error(`${LOG_PREFIX} Error message:`, error.message)
      }
      throw error
    }
  },
}

export type { P256PublicKey, P256Signature }
