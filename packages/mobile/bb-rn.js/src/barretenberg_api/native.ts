import {
  NumberDeserializer,
  VectorDeserializer,
  BoolDeserializer,
  StringDeserializer,
  numToUInt32BE,
  boolToBuffer,
  OutputType,
  serializeBufferable,
} from "../serialize/index.js"
import { Fr, Point, Buffer32, Ptr } from "../types/index.js"
import { NativeModules } from "react-native"

import { BBServerClient } from "./client.js"

interface BarretenbergNativeModule {
  callNativeFunction(functionName: string, args: any[]): Promise<any>
  callNativeFunctionSync(functionName: string, args: any[]): any
  callNativeFunctionWithProgress?(
    functionName: string,
    args: any[],
    progressCallback: (progress: number) => void,
  ): Promise<any>
  initialize?(): void
  installJSIBindingsSync?(): boolean
}

// React Native native module - BBNative bridges to BBSwift
export let nativeModule: BarretenbergNativeModule | null = null

try {
  console.log("[native.ts] 🚀 Initializing Barretenberg Native Module...")
  console.log("[native.ts]    Timestamp:", new Date().toISOString())
  console.log("[native.ts]    Platform:", require("react-native").Platform.OS)

  // Debug: List all available native modules
  const allModules = Object.keys(NativeModules)
  console.log("[native.ts] 📋 Total native modules available:", allModules.length)
  const bbModules = allModules.filter((k) => k.includes("BB") || k.includes("Native"))
  console.log("[native.ts] 🔍 BB/Native modules:", bbModules)

  // Import BBNativeJSI module (the actual JSI module, not BBNative wrapper)
  const BBNativeJSI = NativeModules.BBNativeJSI
  const BBNative = NativeModules.BBNative

  console.log("[native.ts] 🔍 BBNativeJSI module:", BBNativeJSI ? "✅ FOUND" : "❌ NOT FOUND")
  console.log("[native.ts] 🔍 BBNative module:", BBNative ? "✅ FOUND" : "❌ NOT FOUND")

  if (BBNativeJSI) {
    console.log("[native.ts] ✅ BBNativeJSI module loaded successfully")
    const methods = Object.keys(BBNativeJSI)
    console.log("[native.ts] 📋 Available methods:", methods)
    console.log("[native.ts] 📋 Method count:", methods.length)

    // Check for install method
    console.log("[native.ts] 🔍 install method type:", typeof BBNativeJSI.install)
    console.log("[native.ts] 🔍 install is function:", typeof BBNativeJSI.install === "function")

    // Try to install JSI bindings synchronously (like react-native-quick-crypto)
    if (typeof BBNativeJSI.install === "function") {
      console.log("[native.ts] 🔧 Calling BBNativeJSI.install() synchronously...")
      console.log("[native.ts]    This should trigger native install() method")

      const startTime = Date.now()
      const success = BBNativeJSI.install()
      const duration = Date.now() - startTime

      console.log("[native.ts] 📊 install() returned:", success)
      console.log("[native.ts] 📊 install() took:", duration, "ms")
      console.log("[native.ts] 📊 install() return type:", typeof success)

      if (success === true) {
        console.log("[native.ts] ✅ JSI bindings installed successfully!")
        console.log("[native.ts]    Native side should have logged installation details")
      } else {
        console.warn("[native.ts] ⚠️  JSI bindings installation returned false")
        console.warn("[native.ts]    Possible reasons:")
        console.warn("[native.ts]    1. Bridge is nil (Bridgeless mode?)")
        console.warn("[native.ts]    2. Runtime not ready yet")
        console.warn("[native.ts]    3. setBridge: was never called")
      }
    } else {
      console.error("[native.ts] ❌ No install() method found on BBNativeJSI module")
      console.error("[native.ts]    Available methods:", methods)
    }
  } else if (BBNative) {
    console.log("[native.ts] ⚠️  BBNative module found (but not BBNativeJSI)")
    console.log("[native.ts] 📋 BBNative available methods:", Object.keys(BBNative))
  } else {
    console.error("[native.ts] ❌ Neither BBNativeJSI nor BBNative found!")
    console.error("[native.ts]    Available BB modules:", bbModules)
  }

  // Also try BBNative for backward compatibility
  nativeModule = BBNativeJSI || BBNative

  if (nativeModule) {
    console.log("[native.ts] ✅ Using native module:", BBNativeJSI ? "BBNativeJSI" : "BBNative")
  } else {
    console.error("[native.ts] ❌ No native module available!")
  }
} catch (error) {
  console.error("[native.ts] ❌ Error during module initialization:", error)
  console.error(
    "[native.ts]    Error type:",
    error instanceof Error ? error.constructor.name : typeof error,
  )
  if (error instanceof Error) {
    console.error("[native.ts]    Error message:", error.message)
    console.error("[native.ts]    Error stack:", error.stack)
  }
}

// JSI fast-path detection (zero-copy ArrayBuffer bridge)
console.log("[native.ts] 🔍 Checking for JSI fast-path (immediate check)...")
const jsiImmediate = (globalThis as any).__bbnative
console.log("[native.ts]    globalThis.__bbnative:", jsiImmediate ? "✅ EXISTS" : "❌ NOT FOUND")

if (jsiImmediate) {
  console.log("[native.ts]    __bbnative type:", typeof jsiImmediate)
  console.log("[native.ts]    __bbnative keys:", Object.keys(jsiImmediate).slice(0, 5), "...")
  console.log("[native.ts]    acirProveAztecClient:", typeof jsiImmediate.acirProveAztecClient)
}

const hasJSIImmediate = typeof jsiImmediate?.acirProveAztecClient === "function"
console.log("[native.ts]    JSI available (immediate):", hasJSIImmediate ? "✅ YES" : "❌ NO")

if (hasJSIImmediate) {
  console.log("[native.ts] 🎉 JSI fast-path available (zero-copy) - IMMEDIATE!")
} else {
  console.log("[native.ts] ⏳ JSI not available yet, will check again in 100ms...")
}

// Wait a bit for JSI to be installed (in case it's async)
setTimeout(() => {
  console.log("[native.ts] 🔍 Checking for JSI fast-path (delayed check after 100ms)...")
  const jsi = (globalThis as any).__bbnative
  console.log("[native.ts]    globalThis.__bbnative:", jsi ? "✅ EXISTS" : "❌ NOT FOUND")

  if (jsi) {
    console.log("[native.ts]    __bbnative type:", typeof jsi)
    const keys = Object.keys(jsi)
    console.log("[native.ts]    __bbnative method count:", keys.length)
    console.log("[native.ts]    __bbnative methods:", keys.slice(0, 10))
    console.log("[native.ts]    acirProveAztecClient:", typeof jsi.acirProveAztecClient)
    console.log("[native.ts]    srsInitSrs:", typeof jsi.srsInitSrs)
    console.log("[native.ts]    pedersenCommit:", typeof jsi.pedersenCommit)
  }

  const hasJSI = typeof jsi?.acirProveAztecClient === "function"
  console.log("[native.ts]    JSI available (delayed):", hasJSI ? "✅ YES" : "❌ NO")

  if (hasJSI) {
    console.log("[native.ts] 🎉 JSI fast-path available (zero-copy)")
    console.log("[native.ts]    All cryptographic operations will use zero-copy ArrayBuffer")
  } else {
    console.warn("[native.ts] ⚠️  Using legacy Promise bridge (number[] conversion)")
    console.warn("[native.ts]    This will be slower due to data copying")
    console.warn("[native.ts]    Check native logs for why JSI installation failed")
  }
}, 100)

// Export for external checks
const hasJSI = typeof jsiImmediate?.acirProveAztecClient === "function"
// Export jsi reference for use in methods
const jsi = jsiImmediate

// Raw buffer deserializer for React Native bridge (no length prefix)
function RawBufferDeserializer(): OutputType {
  // console.log("RawBufferDeserializer called")
  return {
    fromBuffer: (buf: any) => {
      // Return the buffer as-is, no length prefix
      if (buf instanceof Buffer) return buf
      if (buf instanceof Uint8Array) return buf
      // If it's a BufferReader, read all remaining bytes
      if (buf.buffer) return new Uint8Array(buf.buffer.slice(buf.index))
      return buf
    },
  }
}

/**
 * Serialize arguments for BBSwift native bridge.
 * BBSwift expects raw buffers without length prefixes.
 */
function serializeForNative(arg: any): any {
  // // For objects with toBuffer(), call it directly
  // if (arg && typeof arg.toBuffer === "function") {
  //   const result = arg.toBuffer()
  //   console.log(`  serialized object with toBuffer(): length=${result.length}`)
  //   return result
  // }

  // // For arrays of Fr/Point, concatenate buffers directly (NO vector serialization)
  // // BBSwift expects raw concatenated Fr elements (each 32 bytes)
  // if (Array.isArray(arg)) {
  //   const buffers = arg.map((item: any) =>
  //     item && typeof item.toBuffer === "function" ? item.toBuffer() : item,
  //   )
  //   // Concatenate all buffers without length prefix
  //   const totalLength = buffers.reduce((sum: number, buf: any) => sum + buf.length, 0)
  //   const result = new Uint8Array(totalLength)
  //   let offset = 0
  //   for (const buf of buffers) {
  //     result.set(buf, offset)
  //     offset += buf.length
  //   }
  //   console.log(`  serialized array: ${buffers.length} items, total length=${totalLength}`)
  //   return result
  // }

  // // For primitives
  // if (typeof arg === "number") {
  //   const result = numToUInt32BE(arg)
  //   console.log(`  serialized number: ${arg}`)
  //   return result
  // }

  // if (typeof arg === "boolean") {
  //   const result = boolToBuffer(arg)
  //   console.log(`  serialized boolean: ${arg}`)
  //   return result
  // }

  // // For Uint8Array/Buffer, use as-is (NO length prefix)
  // if (arg instanceof Uint8Array) {
  //   console.log(
  //     `  serialized Uint8Array: length=${arg.length}, first 32 bytes: ${Array.from(arg.slice(0, 32))
  //       .map((b) => b.toString(16).padStart(2, "0"))
  //       .join("")}`,
  //   )
  //   return arg
  // }

  // throw new Error(`Cannot serialize argument of type ${typeof arg}`)
  // For objects with toBuffer(), call it directly
  if (arg && typeof arg.toBuffer === "function") {
    const result = arg.toBuffer()
    // console.log(`  serialized object with toBuffer(): length=${result.length}`)
    // Convert to array for bridge
    return Array.from(result)
  }

  // For arrays of Fr/Point, concatenate buffers
  if (Array.isArray(arg)) {
    const buffers = arg.map((item: any) =>
      item && typeof item.toBuffer === "function" ? item.toBuffer() : item,
    )
    const totalLength = buffers.reduce((sum: number, buf: any) => sum + buf.length, 0)
    const result = new Uint8Array(totalLength)
    let offset = 0
    for (const buf of buffers) {
      result.set(buf, offset)
      offset += buf.length
    }
    // console.log(`  serialized array: ${buffers.length} items, total length=${totalLength}`)
    return Array.from(result)
  }

  // For primitives - pass directly to React Native bridge (DON'T serialize!)
  if (typeof arg === "number") {
    // console.log(`  passing number directly: ${arg}`)
    return arg // Just return the number
  }

  if (typeof arg === "boolean") {
    // console.log(`  passing boolean directly: ${arg}`)
    return arg // Just return the boolean
  }

  // For Uint8Array/Buffer, convert to array for bridge
  if (arg instanceof Uint8Array) {
    // console.log(`  serialized Uint8Array: length=${arg.length}`)
    return Array.from(arg)
  }

  throw new Error(`Cannot serialize argument of type ${typeof arg}`)
}

export class BarretenbergApiNative {
  private callCounter = 0
  private vkCallCounter = 0
  private _bbServerClient?: BBServerClient

  constructor() {}

  private get bbServerClient(): BBServerClient {
    if (!this._bbServerClient) {
      // Get URL from environment variable or use default
      const baseUrl = process.env.BB_SERVER_URL || "http://localhost:3001"
      this._bbServerClient = new BBServerClient({ baseUrl, timeout: 60000 })
    }
    return this._bbServerClient
  }

  private async callNative(
    functionName: string,
    inArgs: any[],
    outTypes: OutputType[],
  ): Promise<any[]> {
    if (!nativeModule) {
      throw new Error(
        "Barretenberg native module not available. Make sure bb-swift is properly linked.",
      )
    }

    this.callCounter++
    // console.log(`\n[Call #${this.callCounter}] callNative: ${functionName}`)

    // console.log("1")

    // Serialize args using raw format (no length prefixes) for BBSwift
    const tSerializeStart = Date.now()
    const serializedArgs = inArgs.map(serializeForNative)
    const tSerializeEnd = Date.now()

    // console.log("2")
    // Convert Uint8Array to regular array for React Native bridge
    // React Native bridge can't properly serialize Uint8Array, so convert to plain arrays
    // const bridgeArgs = serializedArgs.map((arg) => Array.from(arg))
    const bridgeArgs = serializedArgs

    // console.log("3")
    const tBridgeStart = Date.now()
    const result = await nativeModule.callNativeFunction(functionName, bridgeArgs)
    const tBridgeEnd = Date.now()

    // console.log(
    //   "4 - result type:",
    //   typeof result,
    //   "is null:",
    //   result === null,
    //   "is undefined:",
    //   result === undefined,
    // )
    // console.log("4 - result value:", result)
    // if (result !== null && result !== undefined) {
    //   console.log("4 - result constructor:", result.constructor?.name)
    //   console.log("4 - is array:", Array.isArray(result))
    //   if (Array.isArray(result)) {
    //     console.log("4 - result length:", result.length)
    //     if (result.length > 0) {
    //       console.log("4 - result[0] type:", typeof result[0])
    //       console.log("4 - result[0] is array:", Array.isArray(result[0]))
    //     }
    //   }
    // }

    // Handle no output case first
    if (outTypes.length === 0) {
      return []
    }

    // console.log("5")

    // Convert result arrays back to Uint8Array for deserialization
    const tConvertStart = Date.now()
    const convertToUint8Array = (data: any): Uint8Array => {
      // console.log("convertToUint8Array called with data")
      if (data instanceof Uint8Array) return data
      // console.log("data is not a Uint8Array")
      if (Array.isArray(data)) return new Uint8Array(data)
      // console.log("data is not an array")
      if (data?.buffer) return new Uint8Array(data.buffer)
      // console.log("data is not a buffer")
      return data
    }
    // console.log("6")
    const tConvertHelperReady = Date.now()

    // Handle no output case first
    if (outTypes.length === 0) {
      // add log before returning so we see timings for void calls too
      if (functionName === "srs_init_srs" || functionName === "srs_init_grumpkin_srs") {
        console.log(
          `[BarretenbergApiNative][Perf] callNative(${functionName}): serialize=${tSerializeEnd - tSerializeStart}ms, bridge=${tBridgeEnd - tBridgeStart}ms, convert=0ms`,
        )
      }
      return []
    }

    // Handle single output
    if (outTypes.length === 1) {
      // console.log("7")
      // Native module might return single value directly or as array
      if (Array.isArray(result) && result.length > 0 && Array.isArray(result[0])) {
        // console.log("8")
        return [outTypes[0].fromBuffer(convertToUint8Array(result[0]))]
      }
      // console.log("9")
      const out = [outTypes[0].fromBuffer(convertToUint8Array(result))]
      const tConvertEnd = Date.now()
      if (
        functionName === "acir_prove_aztec_client" ||
        functionName === "srs_init_srs" ||
        functionName === "srs_init_grumpkin_srs"
      ) {
        console.log(
          `[BarretenbergApiNative][Perf] callNative(${functionName}): serialize=${tSerializeEnd - tSerializeStart}ms, bridge=${tBridgeEnd - tBridgeStart}ms, convert=${tConvertEnd - tConvertStart}ms (helper=${tConvertHelperReady - tConvertStart}ms)`,
        )
      }
      return out
    }

    // console.log("10")

    // Handle multiple outputs
    if (!Array.isArray(result)) {
      throw new Error(`Expected array result for ${outTypes.length} outputs, got non-array`)
    }

    // console.log("11")

    const out = result.map((r, i) => outTypes[i].fromBuffer(convertToUint8Array(r)))
    const tConvertEnd = Date.now()
    if (
      functionName === "acir_prove_aztec_client" ||
      functionName === "srs_init_srs" ||
      functionName === "srs_init_grumpkin_srs"
    ) {
      console.log(
        `[BarretenbergApiNative][Perf] callNative(${functionName}): serialize=${tSerializeEnd - tSerializeStart}ms, bridge=${tBridgeEnd - tBridgeStart}ms, convert=${tConvertEnd - tConvertStart}ms (helper=${tConvertHelperReady - tConvertStart}ms)`,
      )
    }
    return out
  }

  async pedersenCommit(inputsBuffer: Fr[], ctxIndex: number): Promise<Point> {
    // JSI fast-path (synchronous, <10ms)
    if (hasJSI && typeof jsi.pedersenCommit === "function") {
      // Concatenate Fr buffers
      const inputBytes = new Uint8Array(inputsBuffer.length * 32)
      for (let i = 0; i < inputsBuffer.length; i++) {
        inputBytes.set(inputsBuffer[i].toBuffer(), i * 32)
      }
      const { buffer, byteOffset, byteLength } = inputBytes
      const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)

      const resultAB = await jsi.pedersenCommit(inputAB, ctxIndex)
      return Point.fromBuffer(Buffer.from(new Uint8Array(resultAB)))
    }

    // Fallback to Promise bridge
    const inArgs = [inputsBuffer, ctxIndex]
    const outTypes: OutputType[] = [Point]
    const result = await this.callNative("pedersen_commit", inArgs, outTypes)
    return result[0]
  }

  async pedersenHash(inputsBuffer: Fr[], hashIndex: number): Promise<Fr> {
    // JSI fast-path (synchronous, <10ms)
    if (hasJSI && typeof jsi.pedersenHash === "function") {
      // Concatenate Fr buffers
      const inputBytes = new Uint8Array(inputsBuffer.length * 32)
      for (let i = 0; i < inputsBuffer.length; i++) {
        inputBytes.set(inputsBuffer[i].toBuffer(), i * 32)
      }
      const { buffer, byteOffset, byteLength } = inputBytes
      const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)

      const resultAB = await jsi.pedersenHash(inputAB, hashIndex)
      return Fr.fromBuffer(Buffer.from(new Uint8Array(resultAB)))
    }

    // Fallback to Promise bridge
    const inArgs = [inputsBuffer, hashIndex]
    const outTypes: OutputType[] = [Fr]
    const result = await this.callNative("pedersen_hash", inArgs, outTypes)
    return result[0]
  }

  async pedersenHashes(inputsBuffer: Fr[], hashIndex: number): Promise<Fr> {
    // JSI fast-path (synchronous, <10ms)
    if (hasJSI && typeof jsi.pedersenHashes === "function") {
      // Concatenate Fr buffers
      const inputBytes = new Uint8Array(inputsBuffer.length * 32)
      for (let i = 0; i < inputsBuffer.length; i++) {
        inputBytes.set(inputsBuffer[i].toBuffer(), i * 32)
      }
      const { buffer, byteOffset, byteLength } = inputBytes
      const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)

      const resultAB = await jsi.pedersenHashes(inputAB, hashIndex)
      return Fr.fromBuffer(Buffer.from(new Uint8Array(resultAB)))
    }

    // Fallback to Promise bridge
    const inArgs = [inputsBuffer, hashIndex]
    const outTypes: OutputType[] = [Fr]
    const result = await this.callNative("pedersen_hashes", inArgs, outTypes)
    return result[0]
  }

  async pedersenHashBuffer(inputBuffer: Uint8Array, hashIndex: number): Promise<Fr> {
    // JSI fast-path (synchronous, <10ms)
    if (hasJSI && typeof jsi.pedersenHashBuffer === "function") {
      const { buffer, byteOffset, byteLength } = inputBuffer
      const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)

      const resultAB = await jsi.pedersenHashBuffer(inputAB, hashIndex)
      return Fr.fromBuffer(Buffer.from(new Uint8Array(resultAB)))
    }

    // Fallback to Promise bridge
    const inArgs = [inputBuffer, hashIndex]
    const outTypes: OutputType[] = [Fr]
    const result = await this.callNative("pedersen_hash_buffer", inArgs, outTypes)
    return result[0]
  }

  async poseidon2Hash(inputsBuffer: Fr[]): Promise<Fr> {
    // JSI fast-path (synchronous, <10ms)
    if (hasJSI && typeof jsi.poseidon2Hash === "function") {
      const inputBytes = new Uint8Array(inputsBuffer.length * 32)
      for (let i = 0; i < inputsBuffer.length; i++) {
        inputBytes.set(inputsBuffer[i].toBuffer(), i * 32)
      }
      const { buffer, byteOffset, byteLength } = inputBytes
      const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)
      const resultAB = await jsi.poseidon2Hash(inputAB)
      return Fr.fromBuffer(Buffer.from(new Uint8Array(resultAB)))
    }

    // Fallback to Promise bridge
    const inArgs = [inputsBuffer]
    const outTypes: OutputType[] = [Fr]
    const result = await this.callNative("poseidon2_hash", inArgs, outTypes)
    return result[0]
  }

  async poseidon2Hashes(inputsBuffer: Fr[]): Promise<Fr> {
    // JSI fast-path (synchronous, <10ms)
    if (hasJSI && typeof jsi.poseidon2Hashes === "function") {
      const inputBytes = new Uint8Array(inputsBuffer.length * 32)
      for (let i = 0; i < inputsBuffer.length; i++) {
        inputBytes.set(inputsBuffer[i].toBuffer(), i * 32)
      }
      const { buffer, byteOffset, byteLength } = inputBytes
      const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)
      const resultAB = await jsi.poseidon2Hashes(inputAB)
      return Fr.fromBuffer(Buffer.from(new Uint8Array(resultAB)))
    }

    // Fallback to Promise bridge
    const inArgs = [inputsBuffer]
    const outTypes: OutputType[] = [Fr]
    const result = await this.callNative("poseidon2_hashes", inArgs, outTypes)
    return result[0]
  }

  async poseidon2Permutation(inputsBuffer: Fr[]): Promise<Fr[]> {
    // JSI fast-path (synchronous, <10ms)
    if (hasJSI && typeof jsi.poseidon2Permutation === "function") {
      const inputBytes = new Uint8Array(inputsBuffer.length * 32)
      for (let i = 0; i < inputsBuffer.length; i++) {
        inputBytes.set(inputsBuffer[i].toBuffer(), i * 32)
      }
      const { buffer, byteOffset, byteLength } = inputBytes
      const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)
      const resultAB = await jsi.poseidon2Permutation(inputAB)
      const resultBytes = new Uint8Array(resultAB)
      // Parse: 4-byte length + Fr elements (32 bytes each)
      const count = new DataView(resultBytes.buffer, resultBytes.byteOffset, 4).getUint32(0, false)
      const frs: Fr[] = []
      for (let i = 0; i < count; i++) {
        const offset = 4 + i * 32
        frs.push(Fr.fromBuffer(Buffer.from(resultBytes.slice(offset, offset + 32))))
      }
      return frs
    }

    // Fallback to Promise bridge
    const inArgs = [inputsBuffer]
    const outTypes: OutputType[] = [VectorDeserializer(Fr)]
    const result = await this.callNative("poseidon2_permutation", inArgs, outTypes)
    return result[0]
  }

  async poseidon2HashAccumulate(inputsBuffer: Fr[]): Promise<Fr> {
    // Note: This uses poseidon2Hash internally, no separate JSI binding needed
    return this.poseidon2Hash(inputsBuffer)
  }

  async blake2s(data: Uint8Array): Promise<Buffer32> {
    // JSI fast-path (synchronous, <10ms)
    if (hasJSI && typeof jsi.blake2s === "function") {
      const { buffer, byteOffset, byteLength } = data
      const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)
      const resultAB = await jsi.blake2s(inputAB)
      return Buffer32.fromBuffer(Buffer.from(new Uint8Array(resultAB)))
    }

    // Fallback to Promise bridge
    const inArgs = [data]
    const outTypes: OutputType[] = [Buffer32]
    const result = await this.callNative("blake2s", inArgs, outTypes)
    return result[0]
  }

  async blake2sToField(data: Uint8Array): Promise<Fr> {
    // JSI fast-path (synchronous, <10ms)
    if (hasJSI && typeof jsi.blake2sToField === "function") {
      const { buffer, byteOffset, byteLength } = data
      const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)
      const resultAB = await jsi.blake2sToField(inputAB)
      return Fr.fromBuffer(Buffer.from(new Uint8Array(resultAB)))
    }

    // Fallback to Promise bridge
    const inArgs = [data]
    const outTypes: OutputType[] = [Fr]
    const result = await this.callNative("blake2s_to_field_", inArgs, outTypes)
    return result[0]
  }

  async aesEncryptBufferCbc(
    input: Uint8Array,
    iv: Uint8Array,
    key: Uint8Array,
    length: number,
  ): Promise<Uint8Array> {
    // JSI fast-path (synchronous, <10ms)
    if (hasJSI && typeof jsi.aesEncryptBufferCbc === "function") {
      const { buffer: buf1, byteOffset: off1, byteLength: len1 } = input
      const inputAB = buf1.slice(off1, off1 + len1)
      const { buffer: buf2, byteOffset: off2, byteLength: len2 } = iv
      const ivAB = buf2.slice(off2, off2 + len2)
      const { buffer: buf3, byteOffset: off3, byteLength: len3 } = key
      const keyAB = buf3.slice(off3, off3 + len3)
      const resultAB = await jsi.aesEncryptBufferCbc(inputAB, ivAB, keyAB)
      return new Uint8Array(resultAB)
    }

    // Fallback to Promise bridge
    const inArgs = [input, iv, key, length]
    const outTypes: OutputType[] = [RawBufferDeserializer()]
    const result = await this.callNative("aes_encrypt_buffer_cbc", inArgs, outTypes)
    return result[0]
  }

  async aesDecryptBufferCbc(
    input: Uint8Array,
    iv: Uint8Array,
    key: Uint8Array,
    length: number,
  ): Promise<Uint8Array> {
    // JSI fast-path (synchronous, <10ms)
    if (hasJSI && typeof jsi.aesDecryptBufferCbc === "function") {
      const { buffer: buf1, byteOffset: off1, byteLength: len1 } = input
      const inputAB = buf1.slice(off1, off1 + len1)
      const { buffer: buf2, byteOffset: off2, byteLength: len2 } = iv
      const ivAB = buf2.slice(off2, off2 + len2)
      const { buffer: buf3, byteOffset: off3, byteLength: len3 } = key
      const keyAB = buf3.slice(off3, off3 + len3)
      const resultAB = await jsi.aesDecryptBufferCbc(inputAB, ivAB, keyAB)
      return new Uint8Array(resultAB)
    }

    // Fallback to Promise bridge
    const inArgs = [input, iv, key, length]
    const outTypes: OutputType[] = [RawBufferDeserializer()]
    const result = await this.callNative("aes_decrypt_buffer_cbc", inArgs, outTypes)
    return result[0]
  }

  // MARK: BN254 Functions
  async bn254FrSqrt(fr: Uint8Array): Promise<Uint8Array> {
    // JSI fast-path (synchronous, <10ms)
    if (hasJSI && typeof jsi.bn254FrSqrt === "function") {
      const { buffer, byteOffset, byteLength } = fr
      const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)
      const resultAB = await jsi.bn254FrSqrt(inputAB)
      return new Uint8Array(resultAB)
    }

    // Fallback to Promise bridge
    const inArgs = [fr]
    const outTypes: OutputType[] = [RawBufferDeserializer()]
    const result = await this.callNative("bn254_fr_sqrt", inArgs, outTypes)
    return result[0]
  }

  // MARK: Grumpkin Functions
  async eccGrumpkinMul(point: Buffer, scalar: Uint8Array): Promise<Uint8Array> {
    // JSI fast-path (synchronous, <10ms)
    if (hasJSI && typeof jsi.eccGrumpkinMul === "function") {
      const { buffer: buf1, byteOffset: off1, byteLength: len1 } = point
      const pointAB = buf1.slice(off1, off1 + len1)
      const { buffer: buf2, byteOffset: off2, byteLength: len2 } = scalar
      const scalarAB = buf2.slice(off2, off2 + len2)
      const resultAB = await jsi.eccGrumpkinMul(pointAB, scalarAB)
      return new Uint8Array(resultAB)
    }

    // Fallback to Promise bridge
    const inArgs = [point, scalar]
    const outTypes: OutputType[] = [RawBufferDeserializer()]
    const result = await this.callNative("grumpkin_mul", inArgs, outTypes)
    return result[0]
  }

  async eccGrumpkinAdd(point1: Buffer, point2: Buffer): Promise<Uint8Array> {
    // JSI fast-path (synchronous, <10ms)
    if (hasJSI && typeof jsi.eccGrumpkinAdd === "function") {
      const { buffer: buf1, byteOffset: off1, byteLength: len1 } = point1
      const point1AB = buf1.slice(off1, off1 + len1)
      const { buffer: buf2, byteOffset: off2, byteLength: len2 } = point2
      const point2AB = buf2.slice(off2, off2 + len2)
      const resultAB = await jsi.eccGrumpkinAdd(point1AB, point2AB)
      return new Uint8Array(resultAB)
    }

    // Fallback to Promise bridge
    const inArgs = [point1, point2]
    const outTypes: OutputType[] = [RawBufferDeserializer()]
    const result = await this.callNative("grumpkin_add", inArgs, outTypes)
    return result[0]
  }

  async eccGrumpkinBatchMul(
    points: Buffer,
    scalars: Uint8Array,
    length: number,
  ): Promise<Uint8Array> {
    // JSI fast-path (synchronous, <10ms)
    if (hasJSI && typeof jsi.eccGrumpkinBatchMul === "function") {
      const { buffer: buf1, byteOffset: off1, byteLength: len1 } = points
      const pointsAB = buf1.slice(off1, off1 + len1)
      const { buffer: buf2, byteOffset: off2, byteLength: len2 } = scalars
      const scalarsAB = buf2.slice(off2, off2 + len2)
      const resultAB = await jsi.eccGrumpkinBatchMul(pointsAB, scalarsAB, length)
      return new Uint8Array(resultAB)
    }

    // Fallback to Promise bridge
    const inArgs = [points, scalars, length]
    const outTypes: OutputType[] = [RawBufferDeserializer()]
    const result = await this.callNative("grumpkin_batch_mul", inArgs, outTypes)
    return result[0]
  }

  async eccGrumpkinGetRandomScalarModCircuitModulus(): Promise<Uint8Array> {
    // JSI fast-path (synchronous, <10ms)
    if (hasJSI && typeof jsi.eccGrumpkinGetRandomScalarModCircuitModulus === "function") {
      const resultAB = await jsi.eccGrumpkinGetRandomScalarModCircuitModulus()
      return new Uint8Array(resultAB)
    }

    // Fallback to Promise bridge
    const inArgs: any[] = []
    const outTypes: OutputType[] = [RawBufferDeserializer()]
    const result = await this.callNative("grumpkin_get_random_scalar", inArgs, outTypes)
    return result[0]
  }

  async eccGrumpkinReduce512BufferModCircuitModulus(uint512Buf: Uint8Array): Promise<Uint8Array> {
    // JSI fast-path (synchronous, <10ms)
    if (hasJSI && typeof jsi.eccGrumpkinReduce512BufferModCircuitModulus === "function") {
      const { buffer, byteOffset, byteLength } = uint512Buf
      const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)
      const resultAB = await jsi.eccGrumpkinReduce512BufferModCircuitModulus(inputAB)
      return new Uint8Array(resultAB)
    }

    // Fallback to Promise bridge
    const inArgs = [uint512Buf]
    const outTypes: OutputType[] = [RawBufferDeserializer()]
    const result = await this.callNative("grumpkin_reduce512_buffer", inArgs, outTypes)
    return result[0]
  }

  // MARK: ECDSA Functions
  async ecdsaComputePublicKey(privateKey: Uint8Array): Promise<Uint8Array> {
    // JSI fast-path (synchronous, <10ms)
    if (hasJSI && typeof jsi.ecdsaComputePublicKey === "function") {
      const { buffer, byteOffset, byteLength } = privateKey
      const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)
      const resultAB = await jsi.ecdsaComputePublicKey(inputAB)
      return new Uint8Array(resultAB)
    }

    // Fallback to Promise bridge
    const inArgs = [privateKey]
    const outTypes: OutputType[] = [RawBufferDeserializer()]
    const result = await this.callNative("ecdsa_compute_public_key", inArgs, outTypes)
    return result[0]
  }

  async ecdsaConstructSignature(msg: Uint8Array, privateKey: Uint8Array): Promise<Uint8Array> {
    // JSI fast-path (synchronous, <10ms)
    if (hasJSI && typeof jsi.ecdsaConstructSignature === "function") {
      const { buffer: buf1, byteOffset: off1, byteLength: len1 } = msg
      const msgAB = buf1.slice(off1, off1 + len1)
      const { buffer: buf2, byteOffset: off2, byteLength: len2 } = privateKey
      const keyAB = buf2.slice(off2, off2 + len2)
      const resultAB = await jsi.ecdsaConstructSignature(msgAB, keyAB)
      return new Uint8Array(resultAB)
    }

    // Fallback to Promise bridge
    const inArgs = [msg, privateKey]
    const outTypes: OutputType[] = [RawBufferDeserializer()]
    const result = await this.callNative("ecdsa_construct_signature", inArgs, outTypes)
    return result[0]
  }

  async ecdsaRecoverPublicKey(
    msg: Uint8Array,
    sigR: Uint8Array,
    sigS: Uint8Array,
    sigV: Uint8Array,
  ): Promise<Uint8Array> {
    // JSI fast-path (synchronous, <10ms)
    if (hasJSI && typeof jsi.ecdsaRecoverPublicKeyFromSignature === "function") {
      const { buffer: buf1, byteOffset: off1, byteLength: len1 } = msg
      const msgAB = buf1.slice(off1, off1 + len1)
      const { buffer: buf2, byteOffset: off2, byteLength: len2 } = sigR
      const rAB = buf2.slice(off2, off2 + len2)
      const { buffer: buf3, byteOffset: off3, byteLength: len3 } = sigS
      const sAB = buf3.slice(off3, off3 + len3)
      const v = sigV[0] // Extract single byte
      const resultAB = await jsi.ecdsaRecoverPublicKeyFromSignature(msgAB, rAB, sAB, v)
      return new Uint8Array(resultAB)
    }

    // Fallback to Promise bridge
    const inArgs = [msg, sigR, sigS, sigV]
    const outTypes: OutputType[] = [RawBufferDeserializer()]
    const result = await this.callNative(
      "ecdsa_recover_public_key_from_signature",
      inArgs,
      outTypes,
    )
    return result[0]
  }

  async ecdsaVerifySignature(
    msg: Uint8Array,
    publicKey: Uint8Array,
    sigR: Uint8Array,
    sigS: Uint8Array,
    sigV: Uint8Array,
  ): Promise<boolean> {
    // JSI fast-path (synchronous, <10ms)
    if (hasJSI && typeof jsi.ecdsaVerifySignature === "function") {
      const { buffer: buf1, byteOffset: off1, byteLength: len1 } = msg
      const msgAB = buf1.slice(off1, off1 + len1)
      const { buffer: buf2, byteOffset: off2, byteLength: len2 } = publicKey
      const pkAB = buf2.slice(off2, off2 + len2)
      const { buffer: buf3, byteOffset: off3, byteLength: len3 } = sigR
      const rAB = buf3.slice(off3, off3 + len3)
      const { buffer: buf4, byteOffset: off4, byteLength: len4 } = sigS
      const sAB = buf4.slice(off4, off4 + len4)
      const v = sigV[0] // Extract single byte
      return await jsi.ecdsaVerifySignature(msgAB, pkAB, rAB, sAB, v)
    }

    // Fallback to Promise bridge
    const inArgs = [msg, publicKey, sigR, sigS, sigV]
    const outTypes: OutputType[] = [BoolDeserializer()]
    const result = await this.callNative("ecdsa_verify_signature", inArgs, outTypes)
    return result[0]
  }

  // MARK: Schnorr Functions
  async schnorrComputePublicKey(privateKey: Uint8Array): Promise<Uint8Array> {
    // JSI fast-path (synchronous, <10ms)
    if (hasJSI && typeof jsi.schnorrComputePublicKey === "function") {
      const { buffer, byteOffset, byteLength } = privateKey
      const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)
      const resultAB = await jsi.schnorrComputePublicKey(inputAB)
      return new Uint8Array(resultAB)
    }

    // Fallback to Promise bridge
    const inArgs = [privateKey]
    const outTypes: OutputType[] = [RawBufferDeserializer()]
    const result = await this.callNative("schnorr_compute_public_key", inArgs, outTypes)
    return result[0]
  }

  async schnorrConstructSignature(msg: Uint8Array, privateKey: Uint8Array): Promise<Uint8Array> {
    // JSI fast-path (synchronous, <10ms)
    if (hasJSI && typeof jsi.schnorrConstructSignature === "function") {
      const { buffer: buf1, byteOffset: off1, byteLength: len1 } = msg
      const msgAB = buf1.slice(off1, off1 + len1)
      const { buffer: buf2, byteOffset: off2, byteLength: len2 } = privateKey
      const keyAB = buf2.slice(off2, off2 + len2)
      const resultAB = await jsi.schnorrConstructSignature(msgAB, keyAB)
      return new Uint8Array(resultAB)
    }

    // Fallback to Promise bridge
    const inArgs = [msg, privateKey]
    const outTypes: OutputType[] = [RawBufferDeserializer()]
    const result = await this.callNative("schnorr_construct_signature", inArgs, outTypes)
    return result[0]
  }

  async schnorrVerifySignature(
    msg: Uint8Array,
    publicKey: Uint8Array,
    sigS: Uint8Array,
    sigE: Uint8Array,
  ): Promise<boolean> {
    // JSI fast-path (synchronous, <10ms)
    if (hasJSI && typeof jsi.schnorrVerifySignature === "function") {
      const { buffer: buf1, byteOffset: off1, byteLength: len1 } = msg
      const msgAB = buf1.slice(off1, off1 + len1)
      const { buffer: buf2, byteOffset: off2, byteLength: len2 } = publicKey
      const pkAB = buf2.slice(off2, off2 + len2)
      const { buffer: buf3, byteOffset: off3, byteLength: len3 } = sigS
      const sAB = buf3.slice(off3, off3 + len3)
      const { buffer: buf4, byteOffset: off4, byteLength: len4 } = sigE
      const eAB = buf4.slice(off4, off4 + len4)
      return await jsi.schnorrVerifySignature(msgAB, pkAB, sAB, eAB)
    }

    // Fallback to Promise bridge
    const inArgs = [msg, publicKey, sigS, sigE]
    const outTypes: OutputType[] = [BoolDeserializer()]
    const result = await this.callNative("schnorr_verify_signature", inArgs, outTypes)
    return result[0]
  }

  // MARK: Secp256k1 Functions
  async eccSecp256k1Mul(point: Uint8Array, scalar: Uint8Array): Promise<Uint8Array> {
    // JSI fast-path (synchronous, <10ms)
    if (hasJSI && typeof jsi.eccSecp256k1Mul === "function") {
      const { buffer: buf1, byteOffset: off1, byteLength: len1 } = point
      const pointAB = buf1.slice(off1, off1 + len1)
      const { buffer: buf2, byteOffset: off2, byteLength: len2 } = scalar
      const scalarAB = buf2.slice(off2, off2 + len2)
      const resultAB = await jsi.eccSecp256k1Mul(pointAB, scalarAB)
      return new Uint8Array(resultAB)
    }

    // Fallback to Promise bridge
    const inArgs = [point, scalar]
    const outTypes: OutputType[] = [RawBufferDeserializer()]
    const result = await this.callNative("secp256k1_mul", inArgs, outTypes)
    return result[0]
  }

  async eccSecp256k1GetRandomScalarModCircuitModulus(): Promise<Uint8Array> {
    // JSI fast-path (synchronous, <10ms)
    if (hasJSI && typeof jsi.eccSecp256k1GetRandomScalarModCircuitModulus === "function") {
      const resultAB = await jsi.eccSecp256k1GetRandomScalarModCircuitModulus()
      return new Uint8Array(resultAB)
    }

    // Fallback to Promise bridge
    const inArgs: any[] = []
    const outTypes: OutputType[] = [RawBufferDeserializer()]
    const result = await this.callNative("secp256k1_get_random_scalar", inArgs, outTypes)
    return result[0]
  }

  async eccSecp256k1Reduce512BufferModCircuitModulus(uint512Buf: Uint8Array): Promise<Uint8Array> {
    // JSI fast-path (synchronous, <10ms)
    if (hasJSI && typeof jsi.eccSecp256k1Reduce512BufferModCircuitModulus === "function") {
      const { buffer, byteOffset, byteLength } = uint512Buf
      const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)
      const resultAB = await jsi.eccSecp256k1Reduce512BufferModCircuitModulus(inputAB)
      return new Uint8Array(resultAB)
    }

    // Fallback to Promise bridge
    const inArgs = [uint512Buf]
    const outTypes: OutputType[] = [RawBufferDeserializer()]
    const result = await this.callNative("secp256k1_reduce512_buffer", inArgs, outTypes)
    return result[0]
  }

  async srsInitSrs(
    pointsBuf: Uint8Array,
    numPoints: number,
    g2PointBuf: Uint8Array,
  ): Promise<void> {
    console.log(
      `[BarretenbergApiNative][Perf][SRS] srsInitSrs args: g1=${(pointsBuf.length / 1024 / 1024).toFixed(2)}MB g2=${g2PointBuf.length}B numPoints=${numPoints}`,
    )
    const tStart = Date.now()

    // JSI fast-path (zero-copy ArrayBuffer)
    if (hasJSI) {
      // console.log(`[BarretenbergApiNative] 🚀 Using JSI fast-path for srsInitSrs`)
      const { buffer: buf1, byteOffset: off1, byteLength: len1 } = pointsBuf
      const pointsAB = buf1.slice(off1, off1 + len1)
      const { buffer: buf2, byteOffset: off2, byteLength: len2 } = g2PointBuf
      const g2PointAB = buf2.slice(off2, off2 + len2)

      jsi.srsInitSrs(pointsAB, numPoints, g2PointAB)

      const tEnd = Date.now()
      console.log(`[BarretenbergApiNative][Perf][SRS] srsInitSrs total=${tEnd - tStart}ms (JSI)`)
      return
    }

    // Fallback to Promise bridge
    console.log(`[BarretenbergApiNative] 🔽 Using legacy Promise bridge for srsInitSrs`)
    const inArgs = [pointsBuf, numPoints, g2PointBuf]
    const outTypes: OutputType[] = []
    await this.callNative("srs_init_srs", inArgs, outTypes)
    const tEnd = Date.now()
    console.log(`[BarretenbergApiNative][Perf][SRS] srsInitSrs total=${tEnd - tStart}ms`)
    return
  }

  async srsInitGrumpkinSrs(pointsBuf: Uint8Array, numPoints: number): Promise<void> {
    console.log(
      `[BarretenbergApiNative][Perf][SRS] srsInitGrumpkinSrs args: g1=${(pointsBuf.length / 1024 / 1024).toFixed(2)}MB numPoints=${numPoints}`,
    )
    const tStart = Date.now()

    // JSI fast-path (zero-copy ArrayBuffer)
    if (hasJSI) {
      // console.log(`[BarretenbergApiNative] 🚀 Using JSI fast-path for srsInitGrumpkinSrs`)
      const { buffer, byteOffset, byteLength } = pointsBuf
      const pointsAB = buffer.slice(byteOffset, byteOffset + byteLength)

      jsi.srsInitGrumpkinSrs(pointsAB, numPoints)

      const tEnd = Date.now()
      console.log(
        `[BarretenbergApiNative][Perf][SRS] srsInitGrumpkinSrs total=${tEnd - tStart}ms (JSI)`,
      )
      return
    }

    // Fallback to Promise bridge
    console.log(`[BarretenbergApiNative] 🔽 Using legacy Promise bridge for srsInitGrumpkinSrs`)
    const inArgs = [pointsBuf, numPoints]
    const outTypes: OutputType[] = []
    await this.callNative("srs_init_grumpkin_srs", inArgs, outTypes)
    const tEnd = Date.now()
    console.log(`[BarretenbergApiNative][Perf][SRS] srsInitGrumpkinSrs total=${tEnd - tStart}ms`)
    return
  }

  /**
   * Initialize BN254 SRS from bundled .local file (FAST - no network!)
   * This eliminates 4.5+ seconds of network download on first run
   * @param bundlePath - Path to bn254.local in app bundle
   * @param numPoints - Number of points to use
   */
  async srsInitSrsFromBundle(bundlePath: string, numPoints: number): Promise<void> {
    console.log(
      `[BarretenbergApiNative] 🚀 srsInitSrsFromBundle: path=${bundlePath} numPoints=${numPoints}`,
    )
    const tStart = Date.now()

    // JSI fast-path (synchronous, ~100ms)
    if (hasJSI) {
      jsi.srsInitSrsFromBundle(bundlePath, numPoints)
      const tEnd = Date.now()
      console.log(
        `[BarretenbergApiNative][Perf][SRS] ✅ srsInitSrsFromBundle total=${tEnd - tStart}ms (from bundle via JSI!)`,
      )
      return
    }

    // Fallback to Promise bridge (shouldn't happen, but for completeness)
    console.log(`[BarretenbergApiNative] 🔽 Using legacy Promise bridge for srsInitSrsFromBundle`)
    const inArgs = [bundlePath, numPoints]
    const outTypes: OutputType[] = []
    await this.callNative("srs_init_srs_from_bundle", inArgs, outTypes)
    const tEnd = Date.now()
    console.log(
      `[BarretenbergApiNative][Perf][SRS] ✅ srsInitSrsFromBundle total=${tEnd - tStart}ms (from bundle!)`,
    )
  }

  /**
   * Initialize Grumpkin SRS from bundled .local file (FAST - no network!)
   * This eliminates network download time
   * @param bundlePath - Path to grumpkin.local in app bundle
   * @param numPoints - Number of points to use
   */
  async srsInitGrumpkinSrsFromBundle(bundlePath: string, numPoints: number): Promise<void> {
    console.log(
      `[BarretenbergApiNative] 🚀 srsInitGrumpkinSrsFromBundle: path=${bundlePath} numPoints=${numPoints}`,
    )
    const tStart = Date.now()

    // JSI fast-path (synchronous, ~20ms)
    if (hasJSI) {
      jsi.srsInitGrumpkinSrsFromBundle(bundlePath, numPoints)
      const tEnd = Date.now()
      console.log(
        `[BarretenbergApiNative][Perf][SRS] ✅ srsInitGrumpkinSrsFromBundle total=${tEnd - tStart}ms (from bundle via JSI!)`,
      )
      return
    }

    // Fallback to Promise bridge (shouldn't happen, but for completeness)
    console.log(
      `[BarretenbergApiNative] 🔽 Using legacy Promise bridge for srsInitGrumpkinSrsFromBundle`,
    )
    const inArgs = [bundlePath, numPoints]
    const outTypes: OutputType[] = []
    await this.callNative("srs_init_grumpkin_srs_from_bundle", inArgs, outTypes)
    const tEnd = Date.now()
    console.log(
      `[BarretenbergApiNative][Perf][SRS] ✅ srsInitGrumpkinSrsFromBundle total=${tEnd - tStart}ms (from bundle!)`,
    )
  }

  // async testThreads(threads: number, iterations: number): Promise<number> {
  //   const inArgs = [threads, iterations]
  //   const outTypes: OutputType[] = [NumberDeserializer()]
  //   const result = await this.callNative("test_threads", inArgs, outTypes)
  //   return result[0]
  //   return 9
  // }

  // async commonInitSlabAllocator(circuitSize: number): Promise<void> {
  //   const inArgs = [circuitSize]
  //   const outTypes: OutputType[] = []
  //   await this.callNative("common_init_slab_allocator", inArgs, outTypes)
  //   return
  // }

  // async acirGetCircuitSizes(
  //   constraintSystemBuf: Uint8Array,
  //   recursive: boolean,
  //   honkRecursion: boolean,
  // ): Promise<[number, number]> {
  //   const inArgs = [constraintSystemBuf, recursive, honkRecursion]
  //   const outTypes: OutputType[] = [NumberDeserializer(), NumberDeserializer()]
  //   const result = await this.callNative("acir_get_circuit_sizes", inArgs, outTypes)
  //   return result as any
  // }

  // async acirProveAndVerifyUltraHonk(
  //   constraintSystemBuf: Uint8Array,
  //   witnessBuf: Uint8Array,
  // ): Promise<boolean> {
  //   const inArgs = [constraintSystemBuf, witnessBuf]
  //   const outTypes: OutputType[] = [BoolDeserializer()]
  //   const result = await this.callNative("acir_prove_and_verify_ultra_honk", inArgs, outTypes)
  //   return result[0]
  // }

  // async acirProveAndVerifyMegaHonk(
  //   constraintSystemBuf: Uint8Array,
  //   witnessBuf: Uint8Array,
  // ): Promise<boolean> {
  //   const inArgs = [constraintSystemBuf, witnessBuf]
  //   const outTypes: OutputType[] = [BoolDeserializer()]
  //   const result = await this.callNative("acir_prove_and_verify_mega_honk", inArgs, outTypes)
  //   return result[0]
  // }

  // async acirProveAztecClient(ivcInputsBuf: Uint8Array): Promise<[Uint8Array, Uint8Array]> {
  //   const inArgs = [ivcInputsBuf]
  //   const outTypes: OutputType[] = [RawBufferDeserializer(), RawBufferDeserializer()]
  //   const result = await this.callNative("acir_prove_aztec_client", inArgs, outTypes)
  //   return result as any
  // }

  async acirProveAztecClient(ivcInputsBuf: Uint8Array): Promise<[Uint8Array, Uint8Array]> {
    console.log(
      `[BarretenbergApiNative] acirProveAztecClient called with ${ivcInputsBuf.length} bytes`,
    )

    // JSI fast-path (zero-copy ArrayBuffer)
    if (hasJSI) {
      console.log(`[BarretenbergApiNative] 🚀 Using JSI fast-path (zero-copy)`)
      const startTime = Date.now()

      // Pass ArrayBuffer directly (zero-copy!)
      // Extract the underlying ArrayBuffer from Uint8Array
      const { buffer, byteOffset, byteLength } = ivcInputsBuf
      const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)

      const [proofAB, vkAB] = await jsi.acirProveAztecClient(inputAB)

      const duration = Date.now() - startTime
      console.log(`[BarretenbergApiNative] ✅ JSI returned after ${duration}ms`)

      return [new Uint8Array(proofAB), new Uint8Array(vkAB)]
    }

    // Fallback to Promise bridge (legacy path with number[] conversion)
    console.log(`[BarretenbergApiNative] 🔽 Using legacy Promise bridge (number[] conversion)`)
    const inArgs = [ivcInputsBuf]
    const outTypes: OutputType[] = [RawBufferDeserializer(), RawBufferDeserializer()]

    const startTime = Date.now()
    const result = await this.callNative("acir_prove_aztec_client", inArgs, outTypes)
    const duration = Date.now() - startTime
    console.log(`[BarretenbergApiNative] ✅ Promise bridge returned after ${duration}ms`)

    return result as any
  }

  /**
   * OPTIMIZED Aztec Client IVC Proving (V2)
   *
   * This version eliminates ~4 seconds of JS overhead by performing all
   * witness processing natively in Rust:
   * - Native gzip decompression (10-30x faster)
   * - Native hex parsing & witness serialization (50x faster)
   * - Single data transfer via JSI (vs multiple bridge crossings)
   *
   * @param rawStepsMsgpack MessagePack-encoded array of RawExecutionStep
   * @returns [proof, vk] tuple
   */
  async acirProveAztecClientV2(rawStepsMsgpack: Uint8Array): Promise<[Uint8Array, Uint8Array]> {
    console.log(
      `[BarretenbergApiNative] 🚀 acirProveAztecClientV2 called with ${rawStepsMsgpack.length} bytes (OPTIMIZED!)`,
    )

    if (!hasJSI) {
      throw new Error("acirProveAztecClientV2 requires JSI (not available on this platform)")
    }

    console.log(`[BarretenbergApiNative] 🚀 Using OPTIMIZED V2 path (native witness processing!)`)
    const startTime = Date.now()

    // Pass ArrayBuffer directly (zero-copy!)
    const { buffer, byteOffset, byteLength } = rawStepsMsgpack
    const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)

    const [proofAB, vkAB] = await jsi.acirProveAztecClientV2(inputAB)

    const duration = Date.now() - startTime
    console.log(`[BarretenbergApiNative] ✅ JSI V2 returned after ${duration}ms (saved ~4s!)`)

    return [new Uint8Array(proofAB), new Uint8Array(vkAB)]
  }

  // // OPTIMIZED: Pass compressed data to native, let Rust handle decompression
  // async acirProveAztecClientCompressed(
  //   ivcInputsCompressedBuf: Uint8Array,
  // ): Promise<[Uint8Array, Uint8Array]> {
  //   console.log(
  //     `[BarretenbergApiNative] 🚀 acirProveAztecClientCompressed called with ${ivcInputsCompressedBuf.length} bytes (COMPRESSED!)`,
  //   )
  //   const inArgs = [ivcInputsCompressedBuf]
  //   const outTypes: OutputType[] = [RawBufferDeserializer(), RawBufferDeserializer()]

  //   console.log(`[BarretenbergApiNative] 🔽 Calling native bridge with COMPRESSED data...`)
  //   const startTime = Date.now()
  //   const result = await this.callNative("acir_prove_aztec_client_compressed", inArgs, outTypes)
  //   const duration = Date.now() - startTime
  //   console.log(
  //     `[BarretenbergApiNative] ✅ Native bridge (with decompression) returned after ${duration}ms`,
  //   )

  //   return result as any
  // }

  // async acirVerifyAztecClient(proofBuf: Uint8Array, vkBuf: Uint8Array): Promise<boolean> {
  //   const inArgs = [proofBuf, vkBuf]
  //   const outTypes: OutputType[] = [BoolDeserializer()]
  //   const result = await this.callNative("acir_verify_aztec_client", inArgs, outTypes)
  //   return result[0]
  // }

  // async acirLoadVerificationKey(acirComposerPtr: Ptr, vkBuf: Uint8Array): Promise<void> {
  //   const inArgs = [acirComposerPtr, vkBuf]
  //   const outTypes: OutputType[] = []
  //   await this.callNative("acir_load_verification_key", inArgs, outTypes)
  //   return
  // }

  // async acirInitVerificationKey(acirComposerPtr: Ptr): Promise<void> {
  //   const inArgs = [acirComposerPtr]
  //   const outTypes: OutputType[] = []
  //   await this.callNative("acir_init_verification_key", inArgs, outTypes)
  //   return
  // }

  // async acirGetVerificationKey(acirComposerPtr: Ptr): Promise<Uint8Array> {
  //   const inArgs = [acirComposerPtr]
  //   const outTypes: OutputType[] = [RawBufferDeserializer()]
  //   const result = await this.callNative("acir_get_verification_key", inArgs, outTypes)
  //   return result[0]
  // }

  // async acirGetProvingKey(
  //   acirComposerPtr: Ptr,
  //   acirVec: Uint8Array,
  //   recursive: boolean,
  // ): Promise<Uint8Array> {
  //   const inArgs = [acirComposerPtr, acirVec, recursive]
  //   const outTypes: OutputType[] = [RawBufferDeserializer()]
  //   const result = await this.callNative("acir_get_proving_key", inArgs, outTypes)
  //   return result[0]
  // }

  // async acirVerifyProof(acirComposerPtr: Ptr, proofBuf: Uint8Array): Promise<boolean> {
  //   const inArgs = [acirComposerPtr, proofBuf]
  //   const outTypes: OutputType[] = [BoolDeserializer()]
  //   const result = await this.callNative("acir_verify_proof", inArgs, outTypes)
  //   return result[0]
  // }

  // async acirGetSolidityVerifier(acirComposerPtr: Ptr): Promise<string> {
  //   const inArgs = [acirComposerPtr]
  //   const outTypes: OutputType[] = [StringDeserializer()]
  //   const result = await this.callNative("acir_get_solidity_verifier", inArgs, outTypes)
  //   return result[0]
  // }

  // async acirHonkSolidityVerifier(proofBuf: Uint8Array, vkBuf: Uint8Array): Promise<string> {
  //   const inArgs = [proofBuf, vkBuf]
  //   const outTypes: OutputType[] = [StringDeserializer()]
  //   const result = await this.callNative("acir_honk_solidity_verifier", inArgs, outTypes)
  //   return result[0]
  // }

  // async acirSerializeProofIntoFields(
  //   acirComposerPtr: Ptr,
  //   proofBuf: Uint8Array,
  //   numInnerPublicInputs: number,
  // ): Promise<Fr[]> {
  //   const inArgs = [acirComposerPtr, proofBuf, numInnerPublicInputs]
  //   const outTypes: OutputType[] = [VectorDeserializer(Fr)]
  //   const result = await this.callNative("acir_serialize_proof_into_fields", inArgs, outTypes)
  //   return result[0]
  // }

  // async acirSerializeVerificationKeyIntoFields(acirComposerPtr: Ptr): Promise<[Fr[], Fr]> {
  //   const inArgs = [acirComposerPtr]
  //   const outTypes: OutputType[] = [VectorDeserializer(Fr), Fr]
  //   const result = await this.callNative(
  //     "acir_serialize_verification_key_into_fields",
  //     inArgs,
  //     outTypes,
  //   )
  //   return result as any
  // }

  // async acirProveUltraHonk(
  //   acirVec: Uint8Array,
  //   witnessVec: Uint8Array,
  //   onProgress?: (progress: number) => void,
  // ): Promise<Uint8Array> {
  //   const inArgs = [acirVec, witnessVec]
  //   const outTypes: OutputType[] = [RawBufferDeserializer()]

  //   // Use progress callback if available and provided
  //   if (onProgress && nativeModule?.callNativeFunctionWithProgress) {
  //     const serializedArgs = inArgs.map(serializeForNative)
  //     const bridgeArgs = serializedArgs.map((arg) => Array.from(arg))
  //     const result = await nativeModule.callNativeFunctionWithProgress(
  //       "acir_prove_ultra_honk",
  //       bridgeArgs,
  //       onProgress,
  //     )
  //     // Convert result array back to Uint8Array
  //     const resultBuffer = Array.isArray(result) ? new Uint8Array(result) : result
  //     return outTypes[0].fromBuffer(resultBuffer)
  //   }

  //   const result = await this.callNative("acir_prove_ultra_honk", inArgs, outTypes)
  //   return result[0]
  // }

  // async acirProveUltraKeccakHonk(acirVec: Uint8Array, witnessVec: Uint8Array): Promise<Uint8Array> {
  //   const inArgs = [acirVec, witnessVec]
  //   const outTypes: OutputType[] = [RawBufferDeserializer()]
  //   const result = await this.callNative("acir_prove_ultra_keccak_honk", inArgs, outTypes)
  //   return result[0]
  // }

  // async acirProveUltraKeccakZkHonk(
  //   acirVec: Uint8Array,
  //   witnessVec: Uint8Array,
  // ): Promise<Uint8Array> {
  //   const inArgs = [acirVec, witnessVec]
  //   const outTypes: OutputType[] = [RawBufferDeserializer()]
  //   const result = await this.callNative("acir_prove_ultra_keccak_zk_honk", inArgs, outTypes)
  //   return result[0]
  // }

  // async acirProveUltraStarknetHonk(
  //   acirVec: Uint8Array,
  //   witnessVec: Uint8Array,
  // ): Promise<Uint8Array> {
  //   const inArgs = [acirVec, witnessVec]
  //   const outTypes: OutputType[] = [RawBufferDeserializer()]
  //   const result = await this.callNative("acir_prove_ultra_starknet_honk", inArgs, outTypes)
  //   return result[0]
  // }

  // async acirProveUltraStarknetZkHonk(
  //   acirVec: Uint8Array,
  //   witnessVec: Uint8Array,
  // ): Promise<Uint8Array> {
  //   const inArgs = [acirVec, witnessVec]
  //   const outTypes: OutputType[] = [RawBufferDeserializer()]
  //   const result = await this.callNative("acir_prove_ultra_starknet_zk_honk", inArgs, outTypes)
  //   return result[0]
  // }

  // async acirVerifyUltraHonk(proofBuf: Uint8Array, vkBuf: Uint8Array): Promise<boolean> {
  //   const inArgs = [proofBuf, vkBuf]
  //   const outTypes: OutputType[] = [BoolDeserializer()]
  //   const result = await this.callNative("acir_verify_ultra_honk", inArgs, outTypes)
  //   return result[0]
  // }

  // async acirVerifyUltraKeccakHonk(proofBuf: Uint8Array, vkBuf: Uint8Array): Promise<boolean> {
  //   const inArgs = [proofBuf, vkBuf]
  //   const outTypes: OutputType[] = [BoolDeserializer()]
  //   const result = await this.callNative("acir_verify_ultra_keccak_honk", inArgs, outTypes)
  //   return result[0]
  // }

  // async acirVerifyUltraKeccakZkHonk(proofBuf: Uint8Array, vkBuf: Uint8Array): Promise<boolean> {
  //   const inArgs = [proofBuf, vkBuf]
  //   const outTypes: OutputType[] = [BoolDeserializer()]
  //   const result = await this.callNative("acir_verify_ultra_keccak_zk_honk", inArgs, outTypes)
  //   return result[0]
  // }

  // async acirVerifyUltraStarknetHonk(proofBuf: Uint8Array, vkBuf: Uint8Array): Promise<boolean> {
  //   const inArgs = [proofBuf, vkBuf]
  //   const outTypes: OutputType[] = [BoolDeserializer()]
  //   const result = await this.callNative("acir_verify_ultra_starknet_honk", inArgs, outTypes)
  //   return result[0]
  // }

  // async acirVerifyUltraStarknetZkHonk(proofBuf: Uint8Array, vkBuf: Uint8Array): Promise<boolean> {
  //   const inArgs = [proofBuf, vkBuf]
  //   const outTypes: OutputType[] = [BoolDeserializer()]
  //   const result = await this.callNative("acir_verify_ultra_starknet_zk_honk", inArgs, outTypes)
  //   return result[0]
  // }

  // async acirWriteVkUltraHonk(acirVec: Uint8Array): Promise<Uint8Array> {
  //   const inArgs = [acirVec]
  //   const outTypes: OutputType[] = [RawBufferDeserializer()]
  //   const result = await this.callNative("acir_write_vk_ultra_honk", inArgs, outTypes)
  //   return result[0]
  // }

  // async acirWriteVkUltraKeccakHonk(acirVec: Uint8Array): Promise<Uint8Array> {
  //   const inArgs = [acirVec]
  //   const outTypes: OutputType[] = [RawBufferDeserializer()]
  //   const result = await this.callNative("acir_write_vk_ultra_keccak_honk", inArgs, outTypes)
  //   return result[0]
  // }

  // async acirWriteVkUltraKeccakZkHonk(acirVec: Uint8Array): Promise<Uint8Array> {
  //   const inArgs = [acirVec]
  //   const outTypes: OutputType[] = [RawBufferDeserializer()]
  //   const result = await this.callNative("acir_write_vk_ultra_keccak_zk_honk", inArgs, outTypes)
  //   return result[0]
  // }

  // async acirWriteVkUltraStarknetHonk(acirVec: Uint8Array): Promise<Uint8Array> {
  //   const inArgs = [acirVec]
  //   const outTypes: OutputType[] = [RawBufferDeserializer()]
  //   const result = await this.callNative("acir_write_vk_ultra_starknet_honk", inArgs, outTypes)
  //   return result[0]
  // }

  // async acirWriteVkUltraStarknetZkHonk(acirVec: Uint8Array): Promise<Uint8Array> {
  //   const inArgs = [acirVec]
  //   const outTypes: OutputType[] = [RawBufferDeserializer()]
  //   const result = await this.callNative("acir_write_vk_ultra_starknet_zk_honk", inArgs, outTypes)
  //   return result[0]
  // }

  // async acirProofAsFieldsUltraHonk(proofBuf: Uint8Array): Promise<Fr[]> {
  //   const inArgs = [proofBuf]
  //   const outTypes: OutputType[] = [VectorDeserializer(Fr)]
  //   const result = await this.callNative("acir_proof_as_fields_ultra_honk", inArgs, outTypes)
  //   return result[0]
  // }

  // async acirVkAsFieldsUltraHonk(vkBuf: Uint8Array): Promise<Fr[]> {
  //   const inArgs = [vkBuf]
  //   const outTypes: OutputType[] = [VectorDeserializer(Fr)]
  //   const result = await this.callNative("acir_vk_as_fields_ultra_honk", inArgs, outTypes)
  //   return result[0]
  // }

  // async acirVkAsFieldsMegaHonk(vkBuf: Uint8Array): Promise<Fr[]> {
  //   const inArgs = [vkBuf]
  //   const outTypes: OutputType[] = [VectorDeserializer(Fr)]

  //   this.vkCallCounter++

  //   // Create a simple hash of the input for tracking
  //   const inputHash = vkBuf
  //     .slice(0, 8)
  //     .reduce((acc, byte) => acc + byte.toString(16).padStart(2, "0"), "")
  //   console.log(`\n========================================`)
  //   console.log(`acirVkAsFieldsMegaHonk CALLED [VK Call #${this.vkCallCounter}]`)
  //   console.log(`  timestamp: ${Date.now()}`)
  //   console.log(`  vkBuf length: ${vkBuf.length}`)
  //   console.log(`  vkBuf hash (first 8 bytes): ${inputHash}`)
  //   console.log(
  //     `  vkBuf first 32 bytes: ${Array.from(vkBuf.slice(0, 32))
  //       .map((b) => b.toString(16).padStart(2, "0"))
  //       .join("")}`,
  //   )

  //   const result = await this.callNative("acir_vk_as_fields_mega_honk", inArgs, outTypes)

  //   console.log(`acirVkAsFieldsMegaHonk RETURNED`)
  //   console.log(`  result[0] is null: ${result[0] === null}`)
  //   console.log(`  result[0] is undefined: ${result[0] === undefined}`)
  //   if (result[0]) {
  //     console.log(`  result[0] length: ${result[0].length}`)
  //     console.log(`  result[0] type: ${result[0].constructor.name}`)
  //   }
  //   console.log(`========================================\n`)

  //   if (!result[0]) {
  //     throw new Error("acirVkAsFieldsMegaHonk returned null or undefined result")
  //   }
  //   return result[0]
  // }

  convertToUint8Array = (data: any): Uint8Array => {
    if (data instanceof Uint8Array) return data
    if (Array.isArray(data)) return new Uint8Array(data) // This is the key line!
    if (data?.buffer) return new Uint8Array(data.buffer)
    return data
  }

  // async acirVkAsFieldsMegaHonk(vkBuf: Uint8Array): Promise<Fr[]> {
  //   console.log("acirVkAsFieldsMegaHonk 1")
  //   // const inArgs = [vkBuf].map(serializeBufferable)
  //   const inArgs = [vkBuf]
  //   const outTypes: OutputType[] = [VectorDeserializer(Fr)]
  //   // const result = await this.callNative("acir_vk_as_fields_mega_honk", inArgs, outTypes)

  //   console.log("2")
  //   // Convert Uint8Array to regular array for React Native bridge
  //   // React Native bridge can't properly serialize Uint8Array, so convert to plain arrays
  //   const bridgeArgs = inArgs.map((arg) => Array.from(arg))

  //   // const bridgeArgs = [vkBuf] // 1
  //   //     const bridgeArgs: number[] = Array.from(vkBuf)

  //   console.log("3")
  //   console.log("bridgeArgs len: ", bridgeArgs.length)

  // if (!nativeModule) {
  //   throw new Error(
  //     "Barretenberg native module not available. Make sure bb-swift is properly linked.",
  //   )
  // }
  // const result: any = await nativeModule.callNativeFunction(
  //   "acir_vk_as_fields_mega_honk",
  //   bridgeArgs,
  // )
  //   console.log("4")
  //   console.log("result type:", typeof result)
  //   console.log("result is array:", Array.isArray(result))
  //   console.log("result len:", result.length)

  //   // Detect which scenario we're in
  //   let out: any[]
  //   if (Array.isArray(result) && result.length > 0) {
  //     if (typeof result[0] === "number") {
  //       // Scenario 1: Flat array of numbers [1, 2, 3, 4, ...]
  //       // This means Swift returned a single Data object
  //       console.log("✅ SCENARIO 1: Flat array (single Data from Swift)")
  //       console.log("First few bytes:", result.slice(0, 10))
  //       // out = [outTypes[0].fromBuffer(new Uint8Array(result))]
  //       // out = result.map((r: any, i: number) => outTypes[i].fromBuffer(new Uint8Array(r)))
  // const wrappedResult = [new Uint8Array(result)]
  // out = wrappedResult.map((r, i) => outTypes[i].fromBuffer(r))
  //     } else if (Array.isArray(result[0])) {
  //       // Scenario 2: Array of arrays [[1,2,3], [4,5,6], ...]
  //       // This means Swift returned an array of Data objects
  //       console.log("✅ SCENARIO 2: Array of arrays (multiple Data from Swift)")
  //       console.log("Number of sub-arrays:", result.length)
  //       console.log("First sub-array length:", result[0].length)
  //       console.log("First sub-array first few bytes:", result[0].slice(0, 10))

  //       // Convert each sub-array to Uint8Array and deserialize
  //       const convertToUint8Array = (data: any): Uint8Array => {
  //         if (data instanceof Uint8Array) return data
  //         if (Array.isArray(data)) return new Uint8Array(data)
  //         if (data?.buffer) return new Uint8Array(data.buffer)
  //         return data
  //       }
  //       out = result.map((r: any, i: number) => outTypes[i].fromBuffer(convertToUint8Array(r)))
  //     } else {
  //       console.error("❌ UNKNOWN SCENARIO: result[0] type:", typeof result[0])
  //       throw new Error(`Unexpected result structure: result[0] is ${typeof result[0]}`)
  //     }
  //   } else {
  //     console.error("❌ Result is empty or not an array")
  //     throw new Error("Result is empty or not an array")
  //   }

  //   console.log("5")
  //   console.log("out len:", out.length)
  //   return out[0]
  // }

  async acirVkAsFieldsMegaHonk(vkBuf: Uint8Array): Promise<Fr[]> {
    // JSI fast-path (zero-copy ArrayBuffer)
    if (hasJSI && typeof jsi.acirVkAsFieldsMegaHonk === "function") {
      // console.log(`[BarretenbergApiNative] 🚀 Using JSI fast-path for acirVkAsFieldsMegaHonk`)
      const { buffer, byteOffset, byteLength } = vkBuf
      const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)

      const resultAB = await jsi.acirVkAsFieldsMegaHonk(inputAB)
      const resultBuf = new Uint8Array(resultAB)

      // Parse: 4-byte length + Fr elements (32 bytes each)
      const count = new DataView(resultBuf.buffer, resultBuf.byteOffset, 4).getUint32(0, false)
      const frs: Fr[] = []
      for (let i = 0; i < count; i++) {
        const offset = 4 + i * 32
        frs.push(Fr.fromBuffer(Buffer.from(resultBuf.slice(offset, offset + 32))))
      }
      return frs
    }

    // Fallback to Promise bridge (Swift bridge)
    console.log(`[BarretenbergApiNative] 🔽 Using legacy Promise bridge for acirVkAsFieldsMegaHonk`)
    const input = Array.from(vkBuf) // Convert Uint8Array to number[] for Swift

    if (!nativeModule) {
      throw new Error(
        "Barretenberg native module not available. Make sure bb-swift is properly linked.",
      )
    }

    // Call Swift -> bb_rs -> C++
    const result = await nativeModule.callNativeFunction("acir_vk_as_fields_mega_honk", [input])
    const resultBuf = new Uint8Array(result)

    // Read 4-byte count (big-endian)
    const count = new DataView(resultBuf.buffer, resultBuf.byteOffset, 4).getUint32(0, false)

    const frs: Fr[] = []
    for (let i = 0; i < count; i++) {
      const offset = 4 + i * 32
      frs.push(Fr.fromBuffer(resultBuf.slice(offset, offset + 32)))
    }
    return frs
  }

  // // Replace the current acirVkAsFieldsMegaHonk implementation
  // async acirVkAsFieldsMegaHonk(vkBuf: Uint8Array): Promise<Fr[]> {
  //   // console.log("acirVkAsFieldsMegaHonk called using bb-server: ", vkBuf.length)
  //   try {
  //     const vkBuffer = Buffer.from(vkBuf)
  //     const resultBuffers = await this.bbServerClient.acirVkAsFieldsMegaHonk(vkBuffer)
  //     const frs = resultBuffers.map((buf: any) => Fr.fromBuffer(buf))
  //     return frs
  //   } catch (error) {
  //     console.error("acirVkAsFieldsMegaHonk error:", error)
  //     throw error
  //   }
  // }
  async acirGatesAztecClient(ivcInputsBuf: Uint8Array): Promise<Uint8Array> {
    console.log(
      `[BarretenbergApiNative] acirGatesAztecClient called with ${ivcInputsBuf.length} bytes`,
    )

    // JSI fast-path (zero-copy ArrayBuffer)
    if (hasJSI) {
      // console.log(`[BarretenbergApiNative] 🚀 Using JSI fast-path for acirGatesAztecClient`)
      const startTime = Date.now()

      const { buffer, byteOffset, byteLength } = ivcInputsBuf
      const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)

      const gatesAB = await jsi.acirGatesAztecClient(inputAB)

      const duration = Date.now() - startTime
      console.log(`[BarretenbergApiNative] ✅ JSI returned after ${duration}ms`)

      return new Uint8Array(gatesAB)
    }

    // Fallback to Promise bridge
    console.log(`[BarretenbergApiNative] 🔽 Using legacy Promise bridge for acirGatesAztecClient`)
    const inArgs = [ivcInputsBuf]
    const outTypes: OutputType[] = [RawBufferDeserializer()]
    const result = await this.callNative("acir_gates_aztec_client", inArgs, outTypes)
    return result[0]
  }
}
