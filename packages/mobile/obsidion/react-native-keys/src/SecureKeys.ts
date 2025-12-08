import { Platform, NativeModules } from "react-native"
import type { P256PublicKey, P256Signature } from "./types.js"

const LOG_PREFIX = "[SecureKeys]"

const LINKING_ERROR =
  `The package '@obsidion/react-native-keys' doesn't seem to be linked. Make sure: \n\n` +
  Platform.select({ ios: "- You have run 'pod install'\n", default: "" }) +
  "- You rebuilt the app after installing the package\n" +
  "- You are not using Expo Go (this package requires a custom dev client)"

// Initialize JSI module (like bb-rn pattern)
let jsiInstalled = false

console.log(`${LOG_PREFIX} 🚀 Module initialization starting...`)
console.log(`${LOG_PREFIX} Platform: ${Platform.OS}`)

try {
  console.log(`${LOG_PREFIX} Checking NativeModules.SecureKeys...`)
  const SecureKeysNative = NativeModules.SecureKeys
  console.log(
    `${LOG_PREFIX} NativeModules.SecureKeys:`,
    SecureKeysNative ? "found" : "NOT FOUND",
  )

  if (SecureKeysNative) {
    console.log(`${LOG_PREFIX} Calling install()...`)
    const result = SecureKeysNative.install()
    console.log(`${LOG_PREFIX} install() returned:`, result)
    jsiInstalled = result === true
    if (jsiInstalled) {
      console.log(`${LOG_PREFIX} ✅ JSI bindings installed successfully`)
      console.log(
        `${LOG_PREFIX} globalThis.__secureKeys:`,
        (globalThis as any).__secureKeys ? "available" : "NOT available",
      )
    } else {
      console.error(`${LOG_PREFIX} ❌ JSI install() returned false`)
    }
  } else {
    console.error(`${LOG_PREFIX} ❌ NativeModules.SecureKeys not found`)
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

// JSI bridge reference (installed on globalThis.__secureKeys)
const jsi = (globalThis as any).__secureKeys as
  | {
      createKeyPair(alias: string): Promise<{ publicKey: string }>
      fetchPublicKey(alias: string): Promise<{ publicKey: string }>
      deleteKeyPair(alias: string): Promise<boolean>
      sign(alias: string, messageHex: string): Promise<{ r: string; s: string }>
      hasKey(alias: string): Promise<boolean>
      storeMasterSecret(value: string): Promise<void>
      loadMasterSecret(): Promise<string | null>
      masterSecretExists(): Promise<boolean>
      deleteMasterSecret(): Promise<boolean>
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
 * Secure Keys API for P256 key management, signing, and master secret storage
 * Implements ISecureKeysAPI from @obsidion/sdk
 */
export const SecureKeys = {
  // ============================================================================
  // Signing Key Operations (Secure Enclave P256)
  // ============================================================================

  /**
   * Create a new P256 key pair in the Secure Enclave
   */
  async createKeyPair(alias: string): Promise<P256PublicKey> {
    console.log(`${LOG_PREFIX} ➡️ createKeyPair() called with alias:`, alias)

    if (Platform.OS !== "ios") {
      console.error(`${LOG_PREFIX} ❌ Not iOS platform`)
      throw new Error("SecureKeys is only available on iOS")
    }

    try {
      const secureKeys = ensureJSI()
      console.log(`${LOG_PREFIX} Calling native createKeyPair...`)
      const result = await secureKeys.createKeyPair(alias)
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
      throw new Error("SecureKeys is only available on iOS")
    }

    try {
      const secureKeys = ensureJSI()
      console.log(`${LOG_PREFIX} Calling native fetchPublicKey...`)
      const result = await secureKeys.fetchPublicKey(alias)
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
      throw new Error("SecureKeys is only available on iOS")
    }

    try {
      const secureKeys = ensureJSI()
      console.log(`${LOG_PREFIX} Calling native deleteKeyPair...`)
      const result = await secureKeys.deleteKeyPair(alias)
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
      throw new Error("SecureKeys is only available on iOS")
    }

    const cleanHex = messageHex.startsWith("0x") ? messageHex.slice(2) : messageHex
    console.log(`${LOG_PREFIX} cleanHex length:`, cleanHex.length)

    try {
      const secureKeys = ensureJSI()
      console.log(`${LOG_PREFIX} Calling native sign...`)
      const result = await secureKeys.sign(alias, cleanHex)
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
      const secureKeys = ensureJSI()
      console.log(`${LOG_PREFIX} Calling native hasKey...`)
      const result = await secureKeys.hasKey(alias)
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

  // ============================================================================
  // Master Secret Key (MSK) Operations
  // ============================================================================

  /**
   * Store the master secret key in the Keychain (Face ID / Touch ID gated)
   * @param mskHex - The master secret key as a hex string
   */
  async storeMasterSecret(mskHex: string): Promise<void> {
    console.log(`${LOG_PREFIX} ➡️ storeMasterSecret() called`)

    if (Platform.OS !== "ios") {
      throw new Error("SecureKeys is only available on iOS")
    }

    try {
      const secureKeys = ensureJSI()
      console.log(`${LOG_PREFIX} Calling native storeMasterSecret...`)
      await secureKeys.storeMasterSecret(mskHex)
      console.log(`${LOG_PREFIX} ✅ storeMasterSecret completed`)
    } catch (error) {
      console.error(`${LOG_PREFIX} ❌ storeMasterSecret failed:`, error)
      throw error
    }
  },

  /**
   * Load the master secret key from the Keychain (Face ID / Touch ID gated)
   * @returns The master secret key as a hex string
   */
  async loadMasterSecret(): Promise<string> {
    console.log(`${LOG_PREFIX} ➡️ loadMasterSecret() called`)

    if (Platform.OS !== "ios") {
      throw new Error("SecureKeys is only available on iOS")
    }

    try {
      const secureKeys = ensureJSI()
      console.log(`${LOG_PREFIX} Calling native loadMasterSecret...`)
      const value = await secureKeys.loadMasterSecret()
      if (!value) {
        throw new Error("Master secret key not found")
      }
      console.log(`${LOG_PREFIX} ✅ loadMasterSecret completed`)
      return value
    } catch (error) {
      console.error(`${LOG_PREFIX} ❌ loadMasterSecret failed:`, error)
      throw error
    }
  },

  /**
   * Check if a master secret key exists in the Keychain
   */
  async masterSecretExists(): Promise<boolean> {
    console.log(`${LOG_PREFIX} ➡️ masterSecretExists() called`)

    if (Platform.OS !== "ios") {
      return false
    }

    try {
      const secureKeys = ensureJSI()
      console.log(`${LOG_PREFIX} Calling native masterSecretExists...`)
      const result = await secureKeys.masterSecretExists()
      console.log(`${LOG_PREFIX} ✅ masterSecretExists returned:`, result)
      return result
    } catch (error) {
      console.error(`${LOG_PREFIX} ❌ masterSecretExists failed:`, error)
      return false
    }
  },

  /**
   * Delete the master secret key from the Keychain
   */
  async deleteMasterSecret(): Promise<boolean> {
    console.log(`${LOG_PREFIX} ➡️ deleteMasterSecret() called`)

    if (Platform.OS !== "ios") {
      return false
    }

    try {
      const secureKeys = ensureJSI()
      console.log(`${LOG_PREFIX} Calling native deleteMasterSecret...`)
      const result = await secureKeys.deleteMasterSecret()
      console.log(`${LOG_PREFIX} ✅ deleteMasterSecret returned:`, result)
      return result
    } catch (error) {
      console.error(`${LOG_PREFIX} ❌ deleteMasterSecret failed:`, error)
      return false
    }
  },
}

/**
 * Master Secret Key (MSK) secure storage API (alternative Uint8Array interface)
 *
 * The MSK is stored in the iOS Keychain as a generic password item, synced
 * via iCloud Keychain and gated by biometrics on real devices.
 */
export const SecureMsk = {
  /**
   * Store a 32-byte master secret key in the Keychain (overwrites if exists).
   * Expects a Uint8Array; value is encoded as hex string before passing to native.
   */
  async store(msk: Uint8Array): Promise<void> {
    if (Platform.OS !== "ios") {
      throw new Error("SecureMsk is only available on iOS")
    }

    const secureKeys = ensureJSI()
    const hex = bytesToHex(msk)
    await secureKeys.storeMasterSecret(hex)
  },

  /**
   * Load the master secret key from the Keychain (Face ID / Touch ID gated).
   * Returns a 32-byte Uint8Array.
   */
  async load(): Promise<Uint8Array> {
    if (Platform.OS !== "ios") {
      throw new Error("SecureMsk is only available on iOS")
    }

    const secureKeys = ensureJSI()
    const value = await secureKeys.loadMasterSecret()
    if (!value) {
      throw new Error("Master secret key not found")
    }

    return hexToBytes(value.startsWith("0x") ? value.slice(2) : value)
  },

  /**
   * Check if a master secret key exists in the Keychain.
   */
  async exists(): Promise<boolean> {
    if (Platform.OS !== "ios") {
      return false
    }

    const secureKeys = ensureJSI()
    return secureKeys.masterSecretExists()
  },

  /**
   * Delete the master secret key from the Keychain.
   */
  async delete(): Promise<void> {
    if (Platform.OS !== "ios") {
      return
    }

    const secureKeys = ensureJSI()
    await secureKeys.deleteMasterSecret()
  },
}

export type { P256PublicKey, P256Signature }

