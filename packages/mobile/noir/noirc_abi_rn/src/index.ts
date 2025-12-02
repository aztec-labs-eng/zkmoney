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

// ============================================================================
// Native Module Interface
// ============================================================================

type NativeModuleShape = {
  serializeWitness(witnessJson: string): Promise<string>
  decodeError(abiJson: string, payloadJson: string): Promise<string>
  encode(abiJson: string, inputsJson: string): Promise<string>
  decode(abiJson: string, witnessJson: string): Promise<string>
}

// Static access to native module (legacy Promise bridge - fallback only)
function getNative(): NativeModuleShape {
  const mod = NativeModules.NoircAbiNative as NativeModuleShape | undefined
  if (!mod) throw new Error("NoircAbiNative module not linked")
  return mod
}

// ============================================================================
// JSI Fast-Path (Zero-copy ArrayBuffer communication)
// ============================================================================

// JSI module installed on globalThis by native
interface NoircAbiNativeJSI {
  serializeWitnessJSI(witnessMsgpack: ArrayBuffer): Promise<ArrayBuffer>
  abiEncodeJSI(abiMsgpack: ArrayBuffer, inputsMsgpack: ArrayBuffer): Promise<ArrayBuffer>
  abiDecodeJSI(abiMsgpack: ArrayBuffer, witnessMsgpack: ArrayBuffer): Promise<ArrayBuffer>
}

// Install JSI bindings at module load time
try {
  const NoircAbiNativeJSIModule = NativeModules.NoircAbiNativeJSI as
    | { install?: () => boolean }
    | undefined
  if (NoircAbiNativeJSIModule && typeof NoircAbiNativeJSIModule.install === "function") {
    console.log("[noirc_abi_rn] 🔧 Installing JSI bindings...")
    const success = NoircAbiNativeJSIModule.install()
    console.log("[noirc_abi_rn] 📊 install() returned:", success)
  } else {
    console.log(
      "[noirc_abi_rn] ⚠️  NoircAbiNativeJSI module not found, using Promise bridge fallback",
    )
  }
} catch (error) {
  console.error("[noirc_abi_rn] ❌ Error during JSI installation:", error)
}

const jsi = (globalThis as any).__noircabinative as NoircAbiNativeJSI | undefined
const hasJSI = typeof jsi?.serializeWitnessJSI === "function"

if (hasJSI) {
  console.log(
    "[noirc_abi_rn] ✅ JSI fast-path available (zero-copy ArrayBuffer, eliminates JSON overhead)",
  )
} else {
  console.log("[noirc_abi_rn] ⚠️  JSI not available, using Promise bridge fallback (slower)")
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
 * (Reduces encoding time from 7-11 seconds to ~200ms for 14K witnesses)
 *
 * @param witness - The witness map to convert
 * @returns Binary buffer with all witness entries
 */
function witnessMapToBytes(witness: Map<number, string>): Uint8Array {
  console.log("")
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

// function witnessMapToBytes(witness: Map<number, string>): Uint8Array {
//   // Pre-allocate exact size (no intermediate array!)
//   const buffer = new Uint8Array(witness.size * 36)

//   let offset = 0

//   // Iterate directly over Map (no Array.from allocation!)
//   for (const [index, hexValue] of witness) {
//     // Skip invalid entries
//     if (!hexValue || typeof hexValue !== "string") continue

//     // Write index (big-endian u32) - manual byte writing to avoid DataView issues
//     buffer[offset++] = (index >>> 24) & 0xff
//     buffer[offset++] = (index >>> 16) & 0xff
//     buffer[offset++] = (index >>> 8) & 0xff
//     buffer[offset++] = index & 0xff

//     // Fast hex parsing with direct string indexing
//     const start = hexValue.charCodeAt(0) === 0x30 && hexValue.charCodeAt(1) === 0x78 ? 2 : 0
//     const hexLen = hexValue.length
//     const padStart = 66 - hexLen + start // 64 hex chars + "0x"

//     // Write leading zeros if needed
//     for (let i = 0; i < padStart; i++) {
//       buffer[offset++] = 0
//     }

//     // Parse hex digits in pairs (unrolled for better performance)
//     let hexIdx = start
//     while (hexIdx < hexLen - 1) {
//       const c1 = hexValue.charCodeAt(hexIdx++)
//       const c2 = hexValue.charCodeAt(hexIdx++)

//       // Inline hex lookup (faster than object lookup)
//       const h1 = c1 <= 57 ? c1 - 48 : c1 <= 70 ? c1 - 55 : c1 - 87
//       const h2 = c2 <= 57 ? c2 - 48 : c2 <= 70 ? c2 - 55 : c2 - 87

//       buffer[offset++] = (h1 << 4) | h2
//     }
//   }

//   return buffer.slice(0, offset)
// }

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

/**
 * JSI Fast-Path: serializeWitness
 * Uses MessagePack + zero-copy ArrayBuffer to eliminate JSON overhead
 */
async function serializeWitnessJSI(witnessMap: WitnessMap): Promise<Uint8Array> {
  if (!hasJSI || !jsi) {
    throw new Error("JSI not available")
  }

  // console.log(`[serializeWitnessJSI] Starting with ${witnessMap.size} witness pairs`)

  // Convert WitnessMap to array of pairs [[index, hex], ...]
  const witnessPairs = Array.from(witnessMap.entries())
  // console.log(`[serializeWitnessJSI] Sample pairs:`, witnessPairs.slice(0, 2))

  // Encode to MessagePack (using configured encoder)
  const witnessMsgpack = encoder.encode(witnessPairs)
  const witnessMsgpackAB = toArrayBuffer(witnessMsgpack)
  // console.log(`[serializeWitnessJSI] Encoded to MessagePack: ${witnessMsgpack.length} bytes`)

  // Call JSI function (zero-copy!)
  const t6 = performance.now()
  const resultAB = await jsi.serializeWitnessJSI(witnessMsgpackAB)
  const jsi_call_ms = performance.now() - t6
  // console.log("[serializeWitnessJSI] jsi_call_ms:", jsi_call_ms, jsi_call_ms < 5 ? "🟢" : "🔴")
  // console.log(`[serializeWitnessJSI] JSI returned: ${resultAB.byteLength} bytes`)

  // Return as Uint8Array
  return new Uint8Array(resultAB)
}

/**
 * JSI Fast-Path: abiEncode
 * Uses MessagePack + zero-copy ArrayBuffer to eliminate JSON overhead
 */
async function abiEncodeJSI(abi: any, inputs: Record<string, any>): Promise<WitnessMap> {
  // console.log("abiEncodeJSI")
  if (!hasJSI || !jsi) {
    throw new Error("JSI not available")
  }

  const t_start = performance.now()

  // console.log(
  //   `[abiEncodeJSI] Starting with ABI (${JSON.stringify(abi).length} bytes) and inputs:`,
  //   Object.keys(inputs),
  // )

  // Encode to MessagePack (using configured encoder)
  const t1 = performance.now()
  const binaryAbi = convertHexStringsToBinary(abi) // Convert ABI hex → binary too!
  const abi_to_binary_ms = performance.now() - t1

  const t2 = performance.now()
  const abiMsgpack = encoder.encode(binaryAbi)
  const abi_encode_ms = performance.now() - t2

  const t3 = performance.now()
  const binaryInputs = convertHexStringsToBinary(inputs) // Convert hex → Uint8Array (OPTIMIZED!)
  const inputs_to_binary_ms = performance.now() - t3

  const t4 = performance.now()
  const inputsMsgpack = encoder.encode(binaryInputs) // Encode binary (FAST!)
  const inputs_encode_ms = performance.now() - t4

  const t5 = performance.now()
  const abiMsgpackAB = toArrayBuffer(abiMsgpack)
  const inputsMsgpackAB = toArrayBuffer(inputsMsgpack)
  const to_arraybuffer_ms = performance.now() - t5

  // console.log(
  //   `[abiEncodeJSI] Encoded - ABI: ${abiMsgpack.length} bytes, Inputs: ${inputsMsgpack.length} bytes`,
  // )

  // Call JSI function (zero-copy!)
  const t6 = performance.now()
  const resultAB = await jsi.abiEncodeJSI(abiMsgpackAB, inputsMsgpackAB)
  const jsi_call_ms = performance.now() - t6
  // console.log("[abiEncodeJSI] jsi_call_ms:", jsi_call_ms, jsi_call_ms < 5 ? "🟢" : "🔴")
  // console.log(`[abiEncodeJSI] JSI returned: ${resultAB.byteLength} bytes`)

  // Decode MessagePack result (binary witness format) - FAST!
  const t7 = performance.now()
  const witnessBinary = decoder.decode(new Uint8Array(resultAB)) as Uint8Array
  const result_decode_ms = performance.now() - t7

  // Parse binary format directly to Map - FAST!
  const t8 = performance.now()
  const witnessMap = parseBinaryToWitnessMap(witnessBinary)
  const binary_parse_ms = performance.now() - t8

  const total_ms = performance.now() - t_start

  // console.log(
  //   `[abiEncodeJSI] JS PERF: total=${total_ms.toFixed(1)}ms | abi_to_binary=${abi_to_binary_ms.toFixed(1)}ms abi_encode=${abi_encode_ms.toFixed(1)}ms inputs_to_binary=${inputs_to_binary_ms.toFixed(1)}ms inputs_encode=${inputs_encode_ms.toFixed(1)}ms to_ab=${to_arraybuffer_ms.toFixed(1)}ms jsi_call=${jsi_call_ms.toFixed(1)}ms result_decode=${result_decode_ms.toFixed(1)}ms binary_parse=${binary_parse_ms.toFixed(1)}ms`,
  // )

  // console.log(
  //   `[abiEncodeJSI] Parsed ${witnessMap.size} witness entries from ${witnessBinary.length} bytes, sample:`,
  //   Array.from(witnessMap.entries()).slice(0, 2),
  // )

  // Convert to Map
  return witnessMap
}

/**
 * JSI Fast-Path: abiDecodeBinary
 * Takes BINARY witness data directly (no hex conversion needed!)
 * This is the ultimate fast-path for protocol circuits that return binary witness.
 */
async function abiDecodeBinaryJSI(abi: any, witnessBinary: Uint8Array): Promise<any> {
  // console.log("abiDecodeBinaryJSI")
  if (!hasJSI || !jsi) {
    throw new Error("JSI not available")
  }

  const t_start = performance.now()

  // Convert ABI to binary format
  const t1 = performance.now()
  const binaryAbi = convertHexStringsToBinary(abi)
  const abi_to_binary_ms = performance.now() - t1

  // Encode to MessagePack (using configured encoder)
  const t2 = performance.now()
  const abiMsgpack = encoder.encode(binaryAbi)
  const abi_encode_ms = performance.now() - t2

  // Witness is ALREADY binary - just wrap it in MessagePack!
  const t3 = performance.now()
  const witnessMsgpack = encoder.encode(witnessBinary)
  const witness_encode_ms = performance.now() - t3

  const t4 = performance.now()
  const abiMsgpackAB = toArrayBuffer(abiMsgpack)
  const witnessMsgpackAB = toArrayBuffer(witnessMsgpack)
  const to_arraybuffer_ms = performance.now() - t4

  // console.log(
  //   `[abiDecodeBinaryJSI] Encoded - ABI: ${abiMsgpack.length} bytes, Witness (binary): ${witnessMsgpack.length} bytes (already binary!)`,
  // )

  // Call JSI function (zero-copy!)
  const t5 = performance.now()
  const resultAB = await jsi.abiDecodeJSI(abiMsgpackAB, witnessMsgpackAB)
  const jsi_call_ms = performance.now() - t5
  // console.log("[abiDecodeBinaryJSI] jsi_call_ms:", jsi_call_ms, jsi_call_ms < 5 ? "🟢" : "🔴")
  // console.log(`[abiDecodeBinaryJSI] JSI returned: ${resultAB.byteLength} bytes`)

  // Decode MessagePack result {inputs, return_value} (using configured decoder)
  const t6 = performance.now()
  const result = decoder.decode(new Uint8Array(resultAB))
  const result_decode_ms = performance.now() - t6

  const total_ms = performance.now() - t_start

  // console.log(
  //   `[abiDecodeBinaryJSI] JS PERF: total=${total_ms.toFixed(1)}ms | abi_to_binary=${abi_to_binary_ms.toFixed(1)}ms abi_encode=${abi_encode_ms.toFixed(1)}ms witness_encode=${witness_encode_ms.toFixed(1)}ms to_ab=${to_arraybuffer_ms.toFixed(1)}ms jsi_call=${jsi_call_ms.toFixed(1)}ms result_decode=${result_decode_ms.toFixed(1)}ms`,
  // )

  // console.log("[abiDecodeBinaryJSI] Returning result with keys:", Object.keys(result))
  return result
}

/**
 * JSI Fast-Path: abiDecode
 * Uses MessagePack + zero-copy ArrayBuffer to eliminate JSON overhead
 */
async function abiDecodeJSI(abi: any, witnessMap: WitnessMap): Promise<any> {
  // console.log("abiDecodeJSI")
  if (!hasJSI || !jsi) {
    throw new Error("JSI not available")
  }

  const t_start = performance.now()

  // console.log(
  //   `[abiDecodeJSI] Starting with ABI (${JSON.stringify(abi).length} bytes) and ${witnessMap.size} witness pairs`,
  // )

  // Convert WitnessMap to binary format (FAST! ~200ms instead of 7000ms for msgpack encoding)
  const t1 = performance.now()
  // console.log("3")
  const witnessBinary = witnessMapToBytes(witnessMap)
  // console.log("4")
  const witness_to_binary_ms = performance.now() - t1

  // console.log("5")
  // Convert ABI to binary format too!
  const t2 = performance.now()
  // console.log("6")
  const binaryAbi = convertHexStringsToBinary(abi)
  // console.log("7")
  const abi_to_binary_ms = performance.now() - t2

  // Encode to MessagePack (using configured encoder)
  const t3 = performance.now()
  // console.log("8")
  const abiMsgpack = encoder.encode(binaryAbi)
  // console.log("9")
  const abi_encode_ms = performance.now() - t3

  const t4 = performance.now()
  // console.log("10")
  const witnessMsgpack = encoder.encode(witnessBinary)
  // console.log("11")
  const witness_encode_ms = performance.now() - t4

  const t5 = performance.now()
  // console.log("12")
  const abiMsgpackAB = toArrayBuffer(abiMsgpack)
  // console.log("13")
  const witnessMsgpackAB = toArrayBuffer(witnessMsgpack)
  // console.log("14")
  const to_arraybuffer_ms = performance.now() - t5

  // console.log(
  //   `[abiDecodeJSI] Encoded - ABI: ${abiMsgpack.length} bytes, Witness (binary): ${witnessMsgpack.length} bytes (${witnessMap.size} entries)`,
  // )

  // Call JSI function (zero-copy!)
  const t6 = performance.now()
  const resultAB = await jsi.abiDecodeJSI(abiMsgpackAB, witnessMsgpackAB)
  const jsi_call_ms = performance.now() - t6
  // console.log("[abiDecodeJSI] jsi_call_ms:", jsi_call_ms, jsi_call_ms < 5 ? "🟢" : "🔴")
  // console.log("15")
  // console.log(`[abiDecodeJSI] JSI returned: ${resultAB.byteLength} bytes`)

  // Decode MessagePack result {inputs, return_value} (using configured decoder)
  const t7 = performance.now()
  // console.log("16")
  const result = decoder.decode(new Uint8Array(resultAB))
  // console.log("17")
  const result_decode_ms = performance.now() - t7

  const total_ms = performance.now() - t_start

  // console.log(
  //   `[abiDecodeJSI] JS PERF: total=${total_ms.toFixed(1)}ms | witness_to_binary=${witness_to_binary_ms.toFixed(1)}ms abi_to_binary=${abi_to_binary_ms.toFixed(1)}ms abi_encode=${abi_encode_ms.toFixed(1)}ms witness_encode=${witness_encode_ms.toFixed(1)}ms to_ab=${to_arraybuffer_ms.toFixed(1)}ms jsi_call=${jsi_call_ms.toFixed(1)}ms result_decode=${result_decode_ms.toFixed(1)}ms`,
  // )

  // console.log(`[abiDecodeJSI] Decoded result keys:`, Object.keys(result))
  // console.log(`[abiDecodeJSI] Result structure:`, JSON.stringify(result).substring(0, 200))

  return result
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
  console.log(`[serializeWitness] Called with ${witnessMap.size} witnesses, hasJSI=${hasJSI}`)

  // Use JSI fast-path if available (eliminates JSON overhead)
  if (hasJSI && jsi) {
    console.log("[serializeWitness] Using JSI fast-path")
    return serializeWitnessJSI(witnessMap)
  }

  // Fallback to Promise bridge (slower)
  console.log("[serializeWitness] Using Promise bridge fallback")
  const witnessPairs = Array.from(witnessMap.entries())
  const witnessJson = JSON.stringify(witnessPairs)

  const resJson = await getNative().serializeWitness(witnessJson)
  const result = JSON.parse(resJson)

  if (result.error) {
    throw new Error(`serializeWitness failed: ${result.error.message}`)
  }

  // Decode base64 to Uint8Array
  const base64Data = result.data
  const binaryString = atob(base64Data)
  const bytes = new Uint8Array(binaryString.length)
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i)
  }

  return bytes
}

/**
 * Decodes an error from an assertion payload
 * @param abi - The function ABI
 * @param payload - The raw assertion payload
 * @returns Decoded error message
 */
export async function abiDecodeError(abi: any, payload: RawAssertionPayload): Promise<string> {
  const abiJson = JSON.stringify(abi)
  const payloadJson = JSON.stringify(payload)

  const resJson = await getNative().decodeError(abiJson, payloadJson)
  const result = JSON.parse(resJson)

  if (result.error) {
    // If decoding fails, return a generic error message
    return `Error (selector: ${payload.selector})`
  }

  return result.message
}

/**
 * Encodes inputs according to an ABI
 * @param abi - The function ABI
 * @param inputs - Input values as object
 * @returns Witness map
 */
export async function abiEncode(abi: any, inputs: Record<string, any>): Promise<WitnessMap> {
  // console.log(`[abiEncode] Called with inputs:`, Object.keys(inputs), `hasJSI=${hasJSI}`)

  // Use JSI fast-path if available (eliminates JSON overhead)
  if (hasJSI && jsi) {
    // console.log("[abiEncode] Using JSI fast-path")
    return abiEncodeJSI(abi, inputs)
  }

  // Fallback to Promise bridge (slower)
  // console.log("[abiEncode] Using Promise bridge fallback")
  const abiJson = JSON.stringify(abi)
  const inputsJson = JSON.stringify(inputs)

  const resJson = await getNative().encode(abiJson, inputsJson)
  const result = JSON.parse(resJson)

  if (result.error) {
    throw new Error(`abiEncode failed: ${result.error.message}`)
  }

  // Convert array of [index, hex] pairs to Map
  const witnessMap = new Map<number, string>()
  for (const [index, hex] of result) {
    witnessMap.set(index, hex)
  }

  return witnessMap
}

/**
 * Decodes BINARY witness data according to an ABI (FAST PATH!)
 *
 * This is an optimized version for protocol circuits that already have witness in binary format.
 * It skips the expensive hex→binary conversion (saves ~130ms per call).
 *
 * @param abi - The function ABI
 * @param witnessBinary - Binary witness data (36 bytes per entry: 4-byte index + 32-byte field)
 * @returns Decoded values
 */
export async function abiDecodeBinary(abi: any, witnessBinary: Uint8Array): Promise<any> {
  // console.log(
  //   `[abiDecodeBinary] Called with ${witnessBinary.length} bytes binary witness, hasJSI=${hasJSI}`,
  // )

  // Use JSI fast-path if available
  if (hasJSI && jsi) {
    // console.log("[abiDecodeBinary] Using JSI binary fast-path (NO HEX CONVERSION!)")
    return abiDecodeBinaryJSI(abi, witnessBinary)
  }

  // Fallback: Convert binary to WitnessMap, then use regular path
  // console.log("[abiDecodeBinary] No JSI - converting to WitnessMap first")
  const witnessMap = parseBinaryToWitnessMap(witnessBinary)
  return abiDecode(abi, witnessMap)
}

/**
 * Decodes a witness map according to an ABI
 * @param abi - The function ABI
 * @param witnessMap - The witness map to decode
 * @returns Decoded values
 */
export async function abiDecode(abi: any, witnessMap: WitnessMap): Promise<any> {
  // console.log(`[abiDecode] Called with ${witnessMap.size} witnesses, hasJSI=${hasJSI}`)
  // console.log(
  //   `[abiDecode] ABI parameters:`,
  //   abi.parameters?.map((p: any) => p.name) || "no parameters",
  // )

  // Use JSI fast-path if available (eliminates JSON overhead)
  if (hasJSI && jsi) {
    // console.log("[abiDecode] Using JSI fast-path")
    const result = await abiDecodeJSI(abi, witnessMap)
    // console.log(`[abiDecode] JSI result keys:`, Object.keys(result))
    // console.log(
    //   `[abiDecode] JSI result.inputs keys:`,
    //   result.inputs ? Object.keys(result.inputs) : "no inputs",
    // )
    // console.log(
    //   `[abiDecode] JSI result.return_value:`,
    //   result.return_value !== undefined ? "present" : "undefined",
    // )
    return result
  }

  // Fallback to Promise bridge (slower)
  // console.log("[abiDecode] Using Promise bridge fallback")
  const abiJson = JSON.stringify(abi)
  const witnessPairs = Array.from(witnessMap.entries())
  const witnessJson = JSON.stringify(witnessPairs)

  const resJson = await getNative().decode(abiJson, witnessJson)
  const result = JSON.parse(resJson)

  if (result.error) {
    throw new Error(`abiDecode failed: ${result.error.message}`)
  }

  // console.log(`[abiDecode] Promise bridge result keys:`, Object.keys(result))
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
// Default export (WASM init - no-op for RN)
// ============================================================================

/**
 * Default export for compatibility with WASM version
 * In React Native, the native module is always available, so this is a no-op
 */
export default async function initAbi() {
  // No-op for React Native - native module is always available
  return Promise.resolve()
}
