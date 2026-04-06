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

import "react-native-get-random-values"
import { TextEncoder, TextDecoder } from "text-encoding"

declare const global: any

if (typeof global === "undefined") {
  ;(globalThis as any).global = globalThis
}

if (typeof global.TextEncoder === "undefined") {
  global.TextEncoder = TextEncoder
}
if (typeof global.TextDecoder === "undefined") {
  global.TextDecoder = TextDecoder
}

if (typeof global.BigInt === "undefined") {
  if (typeof BigInt !== "undefined") {
    global.BigInt = BigInt
  }
}

if (typeof global.crypto === "undefined") {
  const getRandomValues = require("react-native-get-random-values")
  global.crypto = { getRandomValues } as any
}

if (typeof global.crypto.randomBytes === "undefined") {
  global.crypto.randomBytes = (len: number) => {
    const array = new Uint8Array(len)
    global.crypto.getRandomValues(array)
    return Buffer.from(array)
  }
}

if (typeof global.Buffer === "undefined") {
  global.Buffer = require("buffer").Buffer
}

// Patch Uint8Array.prototype.toString for Hermes (encoding args like "hex")
const _originalUint8ArrayToString = Uint8Array.prototype.toString
Uint8Array.prototype.toString = function (encoding?: string, start?: number, end?: number): string {
  if (encoding !== undefined) {
    return global.Buffer.from(this).toString(encoding, start, end)
  }
  return _originalUint8ArrayToString.call(this)
}

if (typeof global.WeakRef === "undefined") {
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

if (typeof global.FinalizationRegistry === "undefined") {
  global.FinalizationRegistry = class FinalizationRegistry<T> {
    constructor(_callback: (heldValue: T) => void) {}
    register(_target: object, _heldValue: T, _unregisterToken?: object): void {}
    unregister(_unregisterToken: object): boolean {
      return false
    }
  } as any
}

if (typeof global.process === "undefined") {
  global.process = require("process")
}
if (typeof global.process.env === "undefined") {
  global.process.env = {}
}

if (typeof global.performance === "undefined") {
  global.performance = { now: () => Date.now() } as any
}
