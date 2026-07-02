import { NativeModules } from "react-native"
import type {
  ISecureKeysGrumpkinAPI,
  ISecureKeysMSKAPI,
  ISecureKeysPasskeyIdentityMapAPI,
} from "./types.js"

// Platform.OS triggers PlatformConstants TurboModule which isn't registered in bridgeless mode.
// The native SecureKeys module ships for both iOS (ios/SecureKeys.mm) and Android
// (android/, com.obsidionkeys), so instead of consulting Platform.OS we treat the
// platform as supported whenever the native module is registered.
const isSupportedPlatform = NativeModules.SecureKeys != null

const LOG_PREFIX = "[SecureKeys]"

const LINKING_ERROR =
  "The package '@obsidion/react-native-keys' doesn't seem to be linked. " +
  "Make sure you have run 'pod install' and rebuilt the app after installing the package. " +
  "You are not using Expo Go (this package requires a custom dev client)."

// Initialize JSI module (like bb-rn pattern)
let jsiInstalled = false

console.log(`${LOG_PREFIX} 🚀 Module initialization starting...`)

try {
  console.log(`${LOG_PREFIX} Checking NativeModules.SecureKeys...`)
  const SecureKeysNative = NativeModules.SecureKeys
  console.log(`${LOG_PREFIX} NativeModules.SecureKeys:`, SecureKeysNative ? "found" : "NOT FOUND")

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
// NOTE: The signing key methods (createKeyPair, fetchPublicKey, deleteKeyPair, sign, hasKey)
// are still present in the native bridge but are no longer exposed to TypeScript.
// Only MSK operations are used by the mobile wallet.
const jsi = (globalThis as any).__secureKeys as
  | {
      // MSK operations (active)
      storeMasterSecret(value: string): Promise<void>
      loadMasterSecret(): Promise<string | null>
      deleteMasterSecret(): Promise<boolean>
      // Grumpkin key operations (active)
      storeGrumpkinKey(value: string): Promise<void>
      loadGrumpkinKey(): Promise<string | null>
      grumpkinKeyExists(): Promise<boolean>
      deleteGrumpkinKey(): Promise<boolean>
      // Passkey identity map operations (active)
      storePasskeyIdentityMap(json: string): Promise<void>
      loadPasskeyIdentityMap(): Promise<string | null>
      deletePasskeyIdentityMap(): Promise<boolean>
    }
  | undefined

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
 * Secure Keys API for master secret storage
 *
 * NOTE: The Secure Enclave P256 signing key APIs (createKeyPair, fetchPublicKey,
 * deleteKeyPair, sign, hasKey) are DEPRECATED and no longer used by the mobile wallet.
 * Signing is now handled via passkeys using react-native-passkey.
 *
 * This module now only provides MSK (Master Secret Key) operations for storing
 * the Aztec secret key in the iOS Keychain (biometric-gated reads) or, on
 * Android, encrypted at rest with an AndroidKeyStore AES-GCM key and gated by
 * BiometricPrompt on read.
 *
 * Implements ISecureKeysMSKAPI from types.ts
 */
export const SecureKeys: ISecureKeysMSKAPI = {
  // ============================================================================
  // Master Secret Key (MSK) Operations
  // ============================================================================

  /**
   * Store the master secret key in the Keychain (Face ID / Touch ID gated)
   * @param mskHex - The master secret key as a hex string
   */
  async storeMasterSecret(mskHex: string): Promise<void> {
    console.log(`${LOG_PREFIX} ➡️ storeMasterSecret() called`)

    if (!isSupportedPlatform) {
      throw new Error("SecureKeys is only available on iOS and Android")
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

    if (!isSupportedPlatform) {
      throw new Error("SecureKeys is only available on iOS and Android")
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
   * Delete the master secret key from the Keychain
   */
  async deleteMasterSecret(): Promise<boolean> {
    console.log(`${LOG_PREFIX} ➡️ deleteMasterSecret() called`)

    if (!isSupportedPlatform) {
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
    if (!isSupportedPlatform) {
      throw new Error("SecureMsk is only available on iOS and Android")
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
    if (!isSupportedPlatform) {
      throw new Error("SecureMsk is only available on iOS and Android")
    }

    const secureKeys = ensureJSI()
    const value = await secureKeys.loadMasterSecret()
    if (!value) {
      throw new Error("Master secret key not found")
    }

    return hexToBytes(value.startsWith("0x") ? value.slice(2) : value)
  },

  /**
   * Delete the master secret key from the Keychain.
   */
  async delete(): Promise<void> {
    if (!isSupportedPlatform) {
      return
    }

    const secureKeys = ensureJSI()
    await secureKeys.deleteMasterSecret()
  },
}

/**
 * Grumpkin private key secure storage API.
 *
 * Stored in iOS Keychain with kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
 * and NO biometric flags — reads never trigger FaceID. Device-only, no iCloud sync.
 * On Android: AndroidKeyStore-AES-GCM-encrypted, never biometric-gated.
 */
export const SecureGrumpkinKey: ISecureKeysGrumpkinAPI = {
  async storeGrumpkinKey(hex: string): Promise<void> {
    if (!isSupportedPlatform) {
      throw new Error("SecureGrumpkinKey is only available on iOS and Android")
    }

    const secureKeys = ensureJSI()
    await secureKeys.storeGrumpkinKey(hex)
  },

  async loadGrumpkinKey(): Promise<string | null> {
    if (!isSupportedPlatform) {
      throw new Error("SecureGrumpkinKey is only available on iOS and Android")
    }

    const secureKeys = ensureJSI()
    return secureKeys.loadGrumpkinKey()
  },

  async grumpkinKeyExists(): Promise<boolean> {
    if (!isSupportedPlatform) {
      return false
    }

    try {
      const secureKeys = ensureJSI()
      return await secureKeys.grumpkinKeyExists()
    } catch {
      return false
    }
  },

  async deleteGrumpkinKey(): Promise<boolean> {
    if (!isSupportedPlatform) {
      return false
    }

    const secureKeys = ensureJSI()
    return secureKeys.deleteGrumpkinKey()
  },
}

/**
 * Synced passkey identity map storage API.
 *
 * Stored in iOS Keychain with kSecAttrSynchronizable + AfterFirstUnlock and
 * NO biometric flags — reads never trigger FaceID, and the item syncs via
 * iCloud Keychain (survives reinstall / new device on the same Apple account).
 * On Android there is no keychain-sync equivalent: the map is stored locally
 * only (does NOT survive reinstall or reach other devices).
 */
export const SecurePasskeyIdentityMap: ISecureKeysPasskeyIdentityMapAPI = {
  async storePasskeyIdentityMap(json: string): Promise<void> {
    if (!isSupportedPlatform) {
      throw new Error("SecurePasskeyIdentityMap is only available on iOS and Android")
    }

    const secureKeys = ensureJSI()
    await secureKeys.storePasskeyIdentityMap(json)
  },

  async loadPasskeyIdentityMap(): Promise<string | null> {
    if (!isSupportedPlatform) {
      throw new Error("SecurePasskeyIdentityMap is only available on iOS and Android")
    }

    const secureKeys = ensureJSI()
    return secureKeys.loadPasskeyIdentityMap()
  },

  async deletePasskeyIdentityMap(): Promise<boolean> {
    if (!isSupportedPlatform) {
      return false
    }

    const secureKeys = ensureJSI()
    return secureKeys.deletePasskeyIdentityMap()
  },
}

// NOTE: P256PublicKey and P256Signature types are still exported from types.ts
// for backwards compatibility but are deprecated - signing is now via passkeys.
