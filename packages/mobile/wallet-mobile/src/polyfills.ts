// Polyfill Set methods (intersection, union, etc.) for Hermes
if (typeof (Set.prototype as any).intersection === "undefined") {
  ;(Set.prototype as any).intersection = function <T>(other: Set<T>): Set<T> {
    const result = new Set<T>()
    for (const item of this) {
      if (other.has(item as T)) result.add(item as T)
    }
    return result
  }
}

// Silence warnings before anything else loads

// React Native polyfills for crypto and web APIs
import "react-native-get-random-values"
import "react-native-url-polyfill/auto"
import Constants from "expo-constants"

import { TextEncoder, TextDecoder } from "text-encoding"

// Type declaration for global object
declare const global: any

// Ensure global is available
if (typeof global === "undefined") {
  ;(globalThis as any).global = globalThis
}

// Make them globally available
if (typeof global.TextEncoder === "undefined") {
  global.TextEncoder = TextEncoder
}
if (typeof global.TextDecoder === "undefined") {
  global.TextDecoder = TextDecoder
}

// Add BigInt global if needed (React Native compatibility)
if (typeof global.BigInt === "undefined") {
  if (typeof BigInt !== "undefined") {
    global.BigInt = BigInt
  } else {
    // Fallback for environments without BigInt support
    console.warn("BigInt not supported in this environment")
    global.BigInt = (value: any) => {
      throw new Error("BigInt not supported in this environment")
    }
  }
}

// Add global crypto polyfill if needed
if (typeof global.crypto === "undefined") {
  // Check if running in Expo Go (which doesn't support react-native-get-random-values)
  const isExpoGo = Constants.appOwnership === "expo"

  if (isExpoGo) {
    // Use Web Crypto API fallback for Expo Go
    if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
      global.crypto = crypto
    } else {
      // Final fallback for environments without Web Crypto API
      global.crypto = {
        getRandomValues: (array: Uint8Array) => {
          console.warn("Using pseudo-random fallback in Expo Go - not cryptographically secure!")
          for (let i = 0; i < array.length; i++) {
            array[i] = Math.floor(Math.random() * 256)
          }
          return array
        },
      } as any
    }
  } else {
    // Use react-native-get-random-values for development builds
    const getRandomValues = require("react-native-get-random-values")
    global.crypto = {
      getRandomValues: getRandomValues,
    } as any
  }
}

if (typeof global.crypto.randomBytes === "undefined") {
  global.crypto.randomBytes = (len: number) => {
    const array = new Uint8Array(len)
    global.crypto.getRandomValues(array)
    return Buffer.from(array)
  }
}

// Install `crypto.subtle` for libraries that lazily read `globalThis.crypto.subtle`
// — most notably `@hpke/common`'s `NativeAlgorithm._setup`, which the HPKE
// CipherSuite used by `oxide-lib/encryption.ts` (`sealRequest` /
// `openResponse`) calls for HMAC importKey + sign during HKDF extract/expand.
// `react-native-quick-crypto` provides a partial WebCrypto SubtleCrypto: HMAC,
// SHA, AES, PBKDF2, ECDSA, ECDH all work; X25519 and HKDF-deriveBits do NOT.
// The X25519 gap is patched at the import layer by Metro-aliasing `@hpke/core`
// to a shim that swaps `DhkemX25519HkdfSha256` for the pure-JS variant from
// `@hpke/dhkem-x25519`; HKDF deriveBits is unused because `HkdfSha256` runs
// extract/expand through HMAC importKey + sign, both supported by RNQC. See
// mocks/hpke-core-mobile.js + metroResolvers/index.js.
if (typeof global.crypto.subtle === "undefined") {
  const rnqc = require("react-native-quick-crypto")
  const QuickCrypto = rnqc?.default ?? rnqc
  if (QuickCrypto?.subtle) {
    global.crypto.subtle = QuickCrypto.subtle
  } else {
    console.warn("react-native-quick-crypto subtle not available — HPKE will fail at runtime")
  }
}

// Add Buffer global if needed
if (typeof global.Buffer === "undefined") {
  global.Buffer = require("buffer").Buffer
}

// Patch Uint8Array.prototype.toString to support encoding args (hex, base64, etc.)
// Hermes ignores encoding args on Uint8Array — only Buffer supports them.
// This lets code like `sha256(data).toString("hex")` work without Buffer.from() wraps.
const _originalUint8ArrayToString = Uint8Array.prototype.toString
Uint8Array.prototype.toString = function (encoding?: string, start?: number, end?: number): string {
  if (encoding !== undefined) {
    return global.Buffer.from(this).toString(encoding, start, end)
  }
  return _originalUint8ArrayToString.call(this)
}

// Patch Uint8Array.prototype.copy to match Node Buffer#copy semantics.
// On Hermes, `Buffer#subarray(...)` returns a plain Uint8Array instead of a Buffer,
// so downstream code that does `buf.subarray(...).copy(target, ...)` throws
// "noteValue.copy is not a function". This polyfill gives every Uint8Array the
// same .copy method Buffer has, so untouched upstream Aztec/Noir code works.
// Signature: buf.copy(target, targetStart=0, sourceStart=0, sourceEnd=this.length)
// Returns: number of bytes copied.
if (typeof (Uint8Array.prototype as any).copy !== "function") {
  ;(Uint8Array.prototype as any).copy = function (
    this: Uint8Array,
    target: Uint8Array,
    targetStart: number = 0,
    sourceStart: number = 0,
    sourceEnd: number = this.length,
  ): number {
    const slice = this.subarray(sourceStart, sourceEnd)
    const copyLen = Math.min(slice.length, target.length - targetStart)
    if (copyLen <= 0) return 0
    target.set(copyLen === slice.length ? slice : slice.subarray(0, copyLen), targetStart)
    return copyLen
  }
}

// Add WeakRef polyfill for React Native (required by Aztec SDK)
if (typeof global.WeakRef === "undefined") {
  console.log("Adding WeakRef polyfill for React Native")
  global.WeakRef = class WeakRef<T extends object> {
    private _ref: T

    constructor(target: T) {
      this._ref = target
    }

    deref(): T | undefined {
      return this._ref
    }
  } as any
}

// Add FinalizationRegistry polyfill for React Native (required by Aztec SDK)
if (typeof global.FinalizationRegistry === "undefined") {
  console.log("Adding FinalizationRegistry polyfill for React Native")
  global.FinalizationRegistry = class FinalizationRegistry<T> {
    constructor(callback: (heldValue: T) => void) {
      // No-op implementation for React Native
      // This is safe because it's only used for cleanup optimizations
    }

    register(target: object, heldValue: T, unregisterToken?: object): void {
      // No-op
    }

    unregister(unregisterToken: object): boolean {
      return false
    }
  } as any
}

// Add process global if needed
if (typeof global.process === "undefined") {
  global.process = require("process")
}

// Add environment variables for React Native web compatibility
if (typeof global.process.env === "undefined") {
  global.process.env = {}
}

// Set up environment variables from expo-constants
// This reads from .env file and app.json extra config
global.process.env.ENV = Constants.expoConfig?.extra?.ENV || process.env.ENV || "development"
global.process.env.USE_HARDCODED_ARTIFACT =
  Constants.expoConfig?.extra?.USE_HARDCODED_ARTIFACT ||
  process.env.USE_HARDCODED_ARTIFACT ||
  "false"
global.process.env.USE_LOCAL_ARTIFACT_FOR_TOKEN =
  Constants.expoConfig?.extra?.USE_LOCAL_ARTIFACT_FOR_TOKEN ||
  process.env.USE_LOCAL_ARTIFACT_FOR_TOKEN ||
  "false"
global.process.env.STORE_SECRET_KEY_TO_LOCAL_STORAGE =
  Constants.expoConfig?.extra?.STORE_SECRET_KEY_TO_LOCAL_STORAGE ||
  process.env.STORE_SECRET_KEY_TO_LOCAL_STORAGE ||
  "false"
global.process.env.PXE_URL = Constants.expoConfig?.extra?.PXE_URL || process.env.PXE_URL || ""

// Performance polyfill for React Native
if (typeof global.performance === "undefined") {
  global.performance = {
    now: () => Date.now(),
  } as any
}

// Add setTimeout/setInterval globals if missing (shouldn't be needed but just in case)
if (typeof global.setTimeout === "undefined") {
  global.setTimeout = setTimeout
  global.clearTimeout = clearTimeout
  global.setInterval = setInterval
  global.clearInterval = clearInterval
}

// Add basic console if missing (shouldn't happen in RN but safety first)
if (typeof global.console === "undefined") {
  global.console = console
}

// Silence circular dependency warnings early in the loading process
const silenceCircularWarnings = () => {
  const patterns = ["Require cycle:", "require cycles are allowed", "circular dependency"]

  const shouldSilence = (message: string) => {
    return patterns.some((pattern) => message.includes(pattern))
  }

  // Override console methods
  const originalWarn = console.warn

  console.warn = (...args: any[]) => {
    const message = args.join(" ")
    if (shouldSilence(message)) return
    originalWarn.apply(console, args)
  }

  // Also override global console if it exists
  if (typeof global.console !== "undefined") {
    const globalOriginalWarn = global.console.warn

    global.console.warn = (...args: any[]) => {
      const message = args.join(" ")
      if (shouldSilence(message)) return
      globalOriginalWarn?.apply(global.console, args)
    }
  }
}

// Apply the silencing immediately
silenceCircularWarnings()

// ─── AbortError suppression ──────────────────────────────────────────────
//
// The wallet's `requestLocalCancel` (cancel router) aborts the in-flight
// prove via the bb-react-native-prover's `checkAbort()` throwing
// `AbortError`. The cancel itself is handled correctly downstream (synth
// row marked CANCELLED, UI flips to Cancelled), but two upstream layers
// don't know the abort was intentional and report it as an error:
//
//   1. PXE's pino logger catches the prover's AbortError and writes it
//      via `console.error` (foundation/log/pino-logger.js).
//   2. React Native's unhandled-promise-rejection tracker sees an
//      uncaught rejection somewhere inside the PXE prove pipeline and
//      writes `[Error: Uncaught (in promise, id: N) AbortError: ...]`
//      via `console.error`.
//
// Both surface as red noise during a normal user-initiated cancel. This
// shim drops any `console.error` argument list that contains the literal
// substring "AbortError". Trade-off: a future non-user abort (e.g. a
// watchdog timeout or a second caller of `requestLocalCancel`) would
// also be silenced — accept this knowingly per the cancel-tx ship
// decision; the only current caller is the cancel router and AbortError
// is reserved for this single intentional flow.
const silenceAbortErrors = () => {
  const containsAbortError = (args: unknown[]): boolean => {
    for (const arg of args) {
      if (typeof arg === "string" && arg.includes("AbortError")) return true
      if (arg instanceof Error && arg.name === "AbortError") return true
      if (
        typeof arg === "object" &&
        arg !== null &&
        "message" in arg &&
        typeof (arg as { message: unknown }).message === "string" &&
        ((arg as { message: string }).message.includes("AbortError") ||
          (arg as { message: string }).message === "AbortError")
      ) {
        return true
      }
    }
    return false
  }

  const wrapErrorChannel = (target: Console) => {
    const originalError = target.error.bind(target)
    target.error = (...args: unknown[]) => {
      if (containsAbortError(args)) return
      originalError(...args)
    }
  }

  wrapErrorChannel(console)
  if (typeof global.console !== "undefined" && global.console !== console) {
    wrapErrorChannel(global.console)
  }

  // LogBox (RN's dev-only redbox/yellowbox toast) subscribes to the
  // ExceptionsManager / unhandled-rejection tracker independently of
  // console.error — patching console.error doesn't reach it. Use the
  // public ignore-list to drop AbortError-bearing rejections, including
  // the "Oracle aztec_prv_callPrivateFunction failed ... AbortError"
  // shape that the ACVMRNSimulator surfaces when checkAbort fires
  // mid-oracle.
  try {
    const { LogBox } = require("react-native") as typeof import("react-native")
    LogBox.ignoreLogs([
      /AbortError/,
      /Uncaught \(in promise.*AbortError/,
      /Oracle .* failed in entrypoint.*AbortError/,
    ])
  } catch {
    // LogBox is dev-only; in release builds the require may resolve to a
    // no-op shim. Swallowing here is safe.
  }
}

silenceAbortErrors()
