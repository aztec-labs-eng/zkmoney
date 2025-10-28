// ============================================================================
// Type Exports (matching @aztec/noir-noirc_abi API)
// ============================================================================

import { NativeModules } from "react-native"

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

// Static access to native module
function getNative(): NativeModuleShape {
  const mod = NativeModules.NoircAbiNative as NativeModuleShape | undefined
  if (!mod) throw new Error("NoircAbiNative module not linked")
  return mod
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
  // console.log("calling serializeWitness")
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
 * Decodes a witness map according to an ABI
 * @param abi - The function ABI
 * @param witnessMap - The witness map to decode
 * @returns Decoded values
 */
export async function abiDecode(abi: any, witnessMap: WitnessMap): Promise<any> {
  const abiJson = JSON.stringify(abi)
  const witnessPairs = Array.from(witnessMap.entries())
  const witnessJson = JSON.stringify(witnessPairs)

  const resJson = await getNative().decode(abiJson, witnessJson)
  const result = JSON.parse(resJson)

  if (result.error) {
    throw new Error(`abiDecode failed: ${result.error.message}`)
  }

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
 * InputMap class (minimal implementation)
 */
export class InputMap {
  private data: Record<string, any> = {}

  static new(): InputMap {
    return new InputMap()
  }

  insert(key: string, value: any): void {
    this.data[key] = value
  }

  toObject(): Record<string, any> {
    return { ...this.data }
  }
}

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
