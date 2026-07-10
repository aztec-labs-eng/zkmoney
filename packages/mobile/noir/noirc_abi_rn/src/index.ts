// ============================================================================
// Type Exports (matching @aztec/noir-noirc_abi API)
// ============================================================================

import { NativeModules } from "react-native"
import { Encoder, Decoder } from "msgpackr" // Fast MessagePack for JSI

export type WitnessMap = Map<number, string>

export interface RawAssertionPayload {
  selector: string
  data: string[]
}

// Type for witness inputs - can be binary, WitnessMap, or complex output object
export type WitnessInput =
  | Uint8Array
  | WitnessMap
  | { witness: WitnessMap; witnessBinary?: Uint8Array }

/**
 * Extract witness data from various input formats
 * Internal helper - prefers binary path if available (faster)
 */
function extractWitness(witness: WitnessInput): Uint8Array | WitnessMap {
  // Already binary - use directly (fastest path)
  if (witness instanceof Uint8Array) {
    return witness
  }
  // Has witnessBinary property - use it (fast path)
  if ((witness as any).witnessBinary instanceof Uint8Array) {
    return (witness as any).witnessBinary
  }
  // Plain WitnessMap
  if (witness instanceof Map) {
    return witness
  }
  // Object with witness property
  return (witness as any).witness
}

// ============================================================================
// JSI Native Module (Zero-copy ArrayBuffer communication)
// ============================================================================

// JSI module installed on globalThis by native
export interface NoircAbiRNJSI {
  serializeWitnessJSI(witnessMsgpack: ArrayBuffer): Promise<ArrayBuffer>
  abiEncodeJSI(abiMsgpack: ArrayBuffer, inputsMsgpack: ArrayBuffer): Promise<ArrayBuffer>
  abiDecodeJSI(abiMsgpack: ArrayBuffer, witnessMsgpack: ArrayBuffer): Promise<ArrayBuffer>
  abiDecodeErrorJSI(inputJson: string): string // Synchronous — runs on JS thread
}

// Install JSI bindings at module load time. Each installed module writes its own
// global: NoircAbiRN → __noircabinative (default), NoircAbiRNV4/V5 →
// __noircabinativeV4/V5 (dual-runtime). Only linked modules are present.
for (const name of ["NoircAbiRN", "NoircAbiRNV4", "NoircAbiRNV5"]) {
  try {
    const mod = (NativeModules as any)[name] as { install?: () => boolean } | undefined
    if (mod && typeof mod.install === "function") {
      const success = mod.install()
      console.log(`[noirc_abi_rn] 🔧 ${name}.install() returned:`, success)
    }
  } catch (error) {
    console.error(`[noirc_abi_rn] ❌ Error installing ${name}:`, error)
  }
}

const jsi = (globalThis as any).__noircabinative as NoircAbiRNJSI | undefined
const hasJSI = typeof jsi?.serializeWitnessJSI === "function"

if (hasJSI) {
  console.log("[noirc_abi_rn] ✅ JSI fast-path available (zero-copy ArrayBuffer)")
} else {
  console.error("[noirc_abi_rn] ❌ JSI not available - ABI operations will fail")
  console.error("[noirc_abi_rn]    Check native logs for JSI installation errors")
}

// Active generation's native handle, selected by NAME. noirc has upstream
// (@aztec/stdlib) consumers we can't inject into, so selection is ambient —
// one active generation at a time — not per-call. Defaults to the
// single-runtime global; the dual-generation runtime installs
// __noircabinativeV4/V5 and the toolchain calls setNoircGeneration() for the
// canonical generation at boot (and again on a cutover flip).
// ponytail: single active generation; if concurrent dual-gen ABI is ever
// needed, thread the handle through the abi* signatures like acvm does.
let __activeNoircName = "__noircabinative"

export function setNoircGeneration(globalName: string): void {
  __activeNoircName = globalName
}

export function resolveNoircNative(globalName: string = __activeNoircName): NoircAbiRNJSI | undefined {
  return (globalThis as any)[globalName] as NoircAbiRNJSI | undefined
}

function activeJsi(): NoircAbiRNJSI | undefined {
  return (globalThis as any)[__activeNoircName] as NoircAbiRNJSI | undefined
}

// MessagePack encoder/decoder for JSI communication
// Configure to match JSON behavior for compatibility
const encoder = new Encoder({ useRecords: false })
const decoder = new Decoder({
  useRecords: false,
  mapsAsObjects: true, // Ensure MessagePack maps are decoded as plain JS objects
})

// ============================================================================
// JSI Fast-Path Helper Functions
// ============================================================================

/**
 * Convert Uint8Array to ArrayBuffer (properly aligned for JSI)
 */
function toArrayBuffer(data: Uint8Array): ArrayBuffer {
  const { buffer, byteOffset, byteLength } = data
  // slice() always returns ArrayBuffer (not SharedArrayBuffer)
  return buffer.slice(byteOffset, byteOffset + byteLength) as ArrayBuffer
}

/**
 * Convert WitnessMap to binary format for efficient MessagePack encoding
 *
 * Format: For each entry, write 4 bytes (index) + 32 bytes (field element)
 * This is MUCH faster than encoding hex strings with MessagePack!
 *
 * @param witness - The witness map to convert
 * @returns Binary buffer with all witness entries
 */
function witnessMapToBytes(witness: Map<number, string>): Uint8Array {
  const entries = Array.from(witness.entries())
  const buffer = new Uint8Array(entries.length * 36) // 4 bytes index + 32 bytes value
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength)

  let offset = 0
  for (const [index, hexValue] of entries) {
    // Write index as big-endian u32
    view.setUint32(offset, index, false)
    offset += 4

    // Convert hex string to 32 bytes
    const hex = hexValue.startsWith("0x") ? hexValue.slice(2) : hexValue
    const padded = hex.padStart(64, "0")
    for (let i = 0; i < 32; i++) {
      buffer[offset++] = parseInt(padded.substr(i * 2, 2), 16)
    }
  }

  return buffer
}

// Module-level constant (computed once, reused for all calls)
const HEX_LOOKUP: Record<string, number> = {
  "0": 0,
  "1": 1,
  "2": 2,
  "3": 3,
  "4": 4,
  "5": 5,
  "6": 6,
  "7": 7,
  "8": 8,
  "9": 9,
  "a": 10,
  "b": 11,
  "c": 12,
  "d": 13,
  "e": 14,
  "f": 15,
  "A": 10,
  "B": 11,
  "C": 12,
  "D": 13,
  "E": 14,
  "F": 15,
}

/**
 * Parse binary witness format to Map (FAST!)
 *
 * This is the INVERSE of witnessMapToBytes - used for decoding witness results
 * from Rust that are returned in binary format.
 *
 * Format: [u32 big-endian index, 32-byte field element]*
 *
 * @param binary - Binary buffer containing witness data
 * @returns WitnessMap with hex string values
 */
function parseBinaryToWitnessMap(binary: Uint8Array): Map<number, string> {
  if (binary.length % 36 !== 0) {
    throw new Error(
      `Invalid binary witness format: length ${binary.length} is not a multiple of 36`,
    )
  }

  const witnessMap = new Map<number, string>()

  for (let offset = 0; offset < binary.length; offset += 36) {
    // Read u32 index (big-endian) - manual byte reading to avoid DataView issues
    const index =
      (binary[offset] << 24) |
      (binary[offset + 1] << 16) |
      (binary[offset + 2] << 8) |
      binary[offset + 3]

    // Read 32-byte field element and convert to hex
    let hex = "0x"
    for (let i = 0; i < 32; i++) {
      const byte = binary[offset + 4 + i]
      hex += ((byte >> 4) & 0xf).toString(16)
      hex += (byte & 0xf).toString(16)
    }

    witnessMap.set(index, hex)
  }

  return witnessMap
}

/**
 * Recursively convert hex strings to Uint8Array for faster MessagePack encoding
 * This converts 32-byte field elements (66 char hex strings starting with 0x)
 * to binary format, which MessagePack encodes ~10x faster
 */
function convertHexStringsToBinary(obj: any): any {
  if (obj === null || obj === undefined) {
    return obj
  }

  // Convert hex strings to Uint8Array (32-byte fields only)
  if (typeof obj === "string" && obj.startsWith("0x") && obj.length === 66) {
    const hex = obj.slice(2)
    const buffer = new Uint8Array(32)
    for (let i = 0; i < 64; i += 2) {
      buffer[i / 2] = (HEX_LOOKUP[hex[i]] << 4) | HEX_LOOKUP[hex[i + 1]]
    }
    return buffer
  }

  // Recursively process arrays
  if (Array.isArray(obj)) {
    return obj.map(convertHexStringsToBinary)
  }

  // Recursively process objects
  if (typeof obj === "object") {
    const result: any = {}
    for (const key in obj) {
      result[key] = convertHexStringsToBinary(obj[key])
    }
    return result
  }

  return obj
}

// ============================================================================
// Main API Functions
// ============================================================================

/**
 * Serializes a witness map to a binary format
 * @param witnessMap - Map of witness index to field element hex string
 * @returns Uint8Array of serialized witness
 */
export async function serializeWitness(witnessMap: WitnessMap): Promise<Uint8Array> {
  const j = activeJsi()
  if (typeof j?.serializeWitnessJSI !== "function") {
    throw new Error("JSI not available - cannot serialize witness")
  }

  // Convert WitnessMap to array of pairs [[index, hex], ...]
  const witnessPairs = Array.from(witnessMap.entries())

  // Encode to MessagePack (using configured encoder)
  const witnessMsgpack = encoder.encode(witnessPairs)
  const witnessMsgpackAB = toArrayBuffer(witnessMsgpack)

  // Call JSI function (zero-copy!)
  const resultAB = await j.serializeWitnessJSI(witnessMsgpackAB)

  // Return as Uint8Array
  return new Uint8Array(resultAB)
}

/**
 * Decodes an error from an assertion payload via synchronous JSI → Rust.
 * Mirrors upstream WASM abiDecodeError: returns a string for String/FmtString errors,
 * or a structured object for Custom errors.
 *
 * @param abi - The function ABI (only error_types field is used)
 * @param payload - The raw assertion payload { selector, data }
 * @returns Decoded error message (string) or structured error (object)
 */
export function abiDecodeError(abi: any, payload: RawAssertionPayload): string | Record<string, any> {
  const j = activeJsi()
  if (typeof j?.abiDecodeErrorJSI !== "function") {
    // Fallback if native module not available (shouldn't happen in production)
    return `Error (selector: ${payload.selector})`
  }

  try {
    const input = JSON.stringify({
      error_types: abi.error_types ?? abi.errorTypes ?? {},
      selector: payload.selector,
      data: payload.data,
    })

    const resultJson = j.abiDecodeErrorJSI(input)
    return JSON.parse(resultJson)
  } catch (e) {
    // If native decode fails, return a basic error message rather than crashing
    console.warn("[noirc_abi_rn] abiDecodeError native call failed:", e)
    return `Error (selector: ${payload.selector})`
  }
}

/**
 * Encodes inputs according to an ABI
 * @param abi - The function ABI
 * @param inputs - Input values as object
 * @returns Witness map
 */
export async function abiEncode(abi: any, inputs: Record<string, any>): Promise<WitnessMap> {
  const j = activeJsi()
  if (typeof j?.abiEncodeJSI !== "function") {
    throw new Error("JSI not available - cannot encode ABI")
  }

  const binaryAbi = convertHexStringsToBinary(abi)
  const abiMsgpack = encoder.encode(binaryAbi)

  const binaryInputs = convertHexStringsToBinary(inputs)
  const inputsMsgpack = encoder.encode(binaryInputs)

  const abiMsgpackAB = toArrayBuffer(abiMsgpack)
  const inputsMsgpackAB = toArrayBuffer(inputsMsgpack)

  const resultAB = await j.abiEncodeJSI(abiMsgpackAB, inputsMsgpackAB)

  const witnessBinary = decoder.decode(new Uint8Array(resultAB)) as Uint8Array

  const witnessMap = parseBinaryToWitnessMap(witnessBinary)

  return witnessMap
}

/**
 * Decodes witness data according to an ABI
 *
 * Accepts multiple input formats:
 * - Uint8Array (binary witness) - FAST PATH, no conversion needed
 * - WitnessMap (Map<number, string>) - converted to binary internally
 * - { witnessBinary: Uint8Array, witness?: WitnessMap } - extracts binary (fast path)
 * - { witness: WitnessMap } - extracts WitnessMap
 *
 * @param abi - The function ABI
 * @param witness - Witness data in any supported format
 * @returns Decoded values with { inputs, return_value }
 */
export async function abiDecode(abi: any, witness: WitnessInput): Promise<any> {
  const j = activeJsi()
  if (typeof j?.abiDecodeJSI !== "function") {
    throw new Error("JSI not available - cannot decode ABI")
  }

  // Extract witness from various input formats (prefers binary path)
  const extracted = extractWitness(witness)

  // Convert to binary if needed
  const witnessBinary = extracted instanceof Uint8Array ? extracted : witnessMapToBytes(extracted)

  // Convert ABI to binary format
  const binaryAbi = convertHexStringsToBinary(abi)

  // Encode to MessagePack (using configured encoder)
  const abiMsgpack = encoder.encode(binaryAbi)
  const witnessMsgpack = encoder.encode(witnessBinary)

  const abiMsgpackAB = toArrayBuffer(abiMsgpack)
  const witnessMsgpackAB = toArrayBuffer(witnessMsgpack)

  // Call JSI function (zero-copy!)
  const resultAB = await j.abiDecodeJSI(abiMsgpackAB, witnessMsgpackAB)

  // Decode MessagePack result {inputs, return_value} (using configured decoder)
  const result = decoder.decode(new Uint8Array(resultAB))

  return result
}

// ============================================================================
// Class-based API (for compatibility with some usage patterns)
// ============================================================================

/**
 * Abi class wrapper (minimal implementation)
 */
export class Abi {
  private abiData: any

  constructor(abiData: any) {
    this.abiData = abiData
  }

  static fromBuffer(buffer: Uint8Array): Abi {
    const jsonStr = new TextDecoder().decode(buffer)
    const abiData = JSON.parse(jsonStr)
    return new Abi(abiData)
  }

  async encode(inputs: Record<string, any>): Promise<WitnessMap> {
    return abiEncode(this.abiData, inputs)
  }

  async decode(witnessMap: WitnessMap): Promise<any> {
    return abiDecode(this.abiData, witnessMap)
  }
}

/**
 * InputMap type (plain object for compatibility with WASM version)
 * In the WASM version, this is just a plain JS object that gets deserialized
 */
export type InputMap = Record<string, any>

// ============================================================================
// Additional exported functions for compatibility
// ============================================================================

/**
 * abi_encode function (functional API)
 */
export async function abi_encode(abi: any, inputs: Record<string, any>): Promise<WitnessMap> {
  return abiEncode(abi, inputs)
}

/**
 * abi_decode function (functional API)
 */
export async function abi_decode(abi: any, witnessMap: WitnessMap): Promise<any> {
  return abiDecode(abi, witnessMap)
}

/**
 * abi_type_at function (stub - not commonly used)
 */
export function abi_type_at(_abi: any, _index: number): any {
  throw new Error("abi_type_at not implemented in RN version")
}

// ============================================================================
// Default Export (for compatibility with @aztec/noir-noirc_abi)
// ============================================================================

/**
 * No-op initialization function for compatibility with WASM version.
 * The native module is always available in React Native, so no initialization is needed.
 */
async function initAbi(): Promise<void> {
  // No-op: Native module is always available
  return Promise.resolve()
}

// Export as potentially undefined to match upstream behavior in Node.js environments
// This preserves the @ts-expect-error directive in WASMSimulator.init()
export default initAbi as typeof initAbi | undefined
