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
}

// React Native native module - BBNative bridges to BBSwift
export let nativeModule: BarretenbergNativeModule | null = null

try {
  // Import BBNative module (created in bb-rn.js/ios)
  nativeModule = NativeModules.BBNative

  if (nativeModule) {
    console.log("✅ BBNative module loaded successfully")
  }
} catch (error) {
  console.warn("⚠️ BBNative module not available:", error)
}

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
    const inArgs = [inputsBuffer, ctxIndex]
    const outTypes: OutputType[] = [Point]
    const result = await this.callNative("pedersen_commit", inArgs, outTypes)
    return result[0]
  }

  async pedersenHash(inputsBuffer: Fr[], hashIndex: number): Promise<Fr> {
    const inArgs = [inputsBuffer, hashIndex]
    const outTypes: OutputType[] = [Fr]
    const result = await this.callNative("pedersen_hash", inArgs, outTypes)
    return result[0]
  }

  async pedersenHashes(inputsBuffer: Fr[], hashIndex: number): Promise<Fr> {
    const inArgs = [inputsBuffer, hashIndex]
    const outTypes: OutputType[] = [Fr]
    const result = await this.callNative("pedersen_hashes", inArgs, outTypes)
    return result[0]
  }

  async pedersenHashBuffer(inputBuffer: Uint8Array, hashIndex: number): Promise<Fr> {
    const inArgs = [inputBuffer, hashIndex]
    const outTypes: OutputType[] = [Fr]
    const result = await this.callNative("pedersen_hash_buffer", inArgs, outTypes)
    return result[0]
  }

  async poseidon2Hash(inputsBuffer: Fr[]): Promise<Fr> {
    const inArgs = [inputsBuffer]
    const outTypes: OutputType[] = [Fr]
    const result = await this.callNative("poseidon2_hash", inArgs, outTypes)
    return result[0]
  }

  async poseidon2Hashes(inputsBuffer: Fr[]): Promise<Fr> {
    const inArgs = [inputsBuffer]
    const outTypes: OutputType[] = [Fr]
    const result = await this.callNative("poseidon2_hashes", inArgs, outTypes)
    return result[0]
  }

  async poseidon2Permutation(inputsBuffer: Fr[]): Promise<Fr[]> {
    const inArgs = [inputsBuffer]
    const outTypes: OutputType[] = [VectorDeserializer(Fr)]
    const result = await this.callNative("poseidon2_permutation", inArgs, outTypes)
    return result[0]
  }

  async poseidon2HashAccumulate(inputsBuffer: Fr[]): Promise<Fr> {
    const inArgs = [inputsBuffer]
    const outTypes: OutputType[] = [Fr]
    const result = await this.callNative("poseidon2_hash_accumulate", inArgs, outTypes)
    return result[0]
  }

  async blake2s(data: Uint8Array): Promise<Buffer32> {
    const inArgs = [data]
    const outTypes: OutputType[] = [Buffer32]
    const result = await this.callNative("blake2s", inArgs, outTypes)
    return result[0]
  }

  async blake2sToField(data: Uint8Array): Promise<Fr> {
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
    const inArgs = [input, iv, key, length]
    const outTypes: OutputType[] = [RawBufferDeserializer()]
    const result = await this.callNative("aes_decrypt_buffer_cbc", inArgs, outTypes)
    return result[0]
  }

  // MARK: BN254 Functions
  async bn254FrSqrt(fr: Uint8Array): Promise<Uint8Array> {
    const inArgs = [fr]
    const outTypes: OutputType[] = [RawBufferDeserializer()]
    const result = await this.callNative("bn254_fr_sqrt", inArgs, outTypes)
    return result[0]
  }

  // MARK: Grumpkin Functions
  async eccGrumpkinMul(point: Buffer, scalar: Uint8Array): Promise<Uint8Array> {
    const inArgs = [point, scalar]
    const outTypes: OutputType[] = [RawBufferDeserializer()]
    const result = await this.callNative("grumpkin_mul", inArgs, outTypes)
    return result[0]
  }

  async eccGrumpkinAdd(point1: Buffer, point2: Buffer): Promise<Uint8Array> {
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
    const inArgs = [points, scalars, length]
    const outTypes: OutputType[] = [RawBufferDeserializer()]
    const result = await this.callNative("grumpkin_batch_mul", inArgs, outTypes)
    return result[0]
  }

  async eccGrumpkinGetRandomScalarModCircuitModulus(): Promise<Uint8Array> {
    const inArgs: any[] = []
    const outTypes: OutputType[] = [RawBufferDeserializer()]
    const result = await this.callNative("grumpkin_get_random_scalar", inArgs, outTypes)
    return result[0]
  }

  async eccGrumpkinReduce512BufferModCircuitModulus(uint512Buf: Uint8Array): Promise<Uint8Array> {
    const inArgs = [uint512Buf]
    const outTypes: OutputType[] = [RawBufferDeserializer()]
    const result = await this.callNative("grumpkin_reduce512_buffer", inArgs, outTypes)
    return result[0]
  }

  // MARK: ECDSA Functions
  async ecdsaComputePublicKey(privateKey: Uint8Array): Promise<Uint8Array> {
    const inArgs = [privateKey]
    const outTypes: OutputType[] = [RawBufferDeserializer()]
    const result = await this.callNative("ecdsa_compute_public_key", inArgs, outTypes)
    return result[0]
  }

  async ecdsaConstructSignature(msg: Uint8Array, privateKey: Uint8Array): Promise<Uint8Array> {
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
    const inArgs = [msg, publicKey, sigR, sigS, sigV]
    const outTypes: OutputType[] = [BoolDeserializer()]
    const result = await this.callNative("ecdsa_verify_signature", inArgs, outTypes)
    return result[0]
  }

  // MARK: Schnorr Functions
  async schnorrComputePublicKey(privateKey: Uint8Array): Promise<Uint8Array> {
    const inArgs = [privateKey]
    const outTypes: OutputType[] = [RawBufferDeserializer()]
    const result = await this.callNative("schnorr_compute_public_key", inArgs, outTypes)
    return result[0]
  }

  async schnorrConstructSignature(msg: Uint8Array, privateKey: Uint8Array): Promise<Uint8Array> {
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
    const inArgs = [msg, publicKey, sigS, sigE]
    const outTypes: OutputType[] = [BoolDeserializer()]
    const result = await this.callNative("schnorr_verify_signature", inArgs, outTypes)
    return result[0]
  }

  // MARK: Secp256k1 Functions
  async eccSecp256k1Mul(point: Uint8Array, scalar: Uint8Array): Promise<Uint8Array> {
    const inArgs = [point, scalar]
    const outTypes: OutputType[] = [RawBufferDeserializer()]
    const result = await this.callNative("secp256k1_mul", inArgs, outTypes)
    return result[0]
  }

  async eccSecp256k1GetRandomScalarModCircuitModulus(): Promise<Uint8Array> {
    const inArgs: any[] = []
    const outTypes: OutputType[] = [RawBufferDeserializer()]
    const result = await this.callNative("secp256k1_get_random_scalar", inArgs, outTypes)
    return result[0]
  }

  async eccSecp256k1Reduce512BufferModCircuitModulus(uint512Buf: Uint8Array): Promise<Uint8Array> {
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
    const inArgs = [pointsBuf, numPoints]
    const outTypes: OutputType[] = []
    await this.callNative("srs_init_grumpkin_srs", inArgs, outTypes)
    const tEnd = Date.now()
    console.log(`[BarretenbergApiNative][Perf][SRS] srsInitGrumpkinSrs total=${tEnd - tStart}ms`)
    return
  }

  async testThreads(threads: number, iterations: number): Promise<number> {
    const inArgs = [threads, iterations]
    const outTypes: OutputType[] = [NumberDeserializer()]
    const result = await this.callNative("test_threads", inArgs, outTypes)
    return result[0]
  }

  async commonInitSlabAllocator(circuitSize: number): Promise<void> {
    const inArgs = [circuitSize]
    const outTypes: OutputType[] = []
    await this.callNative("common_init_slab_allocator", inArgs, outTypes)
    return
  }

  async acirGetCircuitSizes(
    constraintSystemBuf: Uint8Array,
    recursive: boolean,
    honkRecursion: boolean,
  ): Promise<[number, number]> {
    const inArgs = [constraintSystemBuf, recursive, honkRecursion]
    const outTypes: OutputType[] = [NumberDeserializer(), NumberDeserializer()]
    const result = await this.callNative("acir_get_circuit_sizes", inArgs, outTypes)
    return result as any
  }

  async acirProveAndVerifyUltraHonk(
    constraintSystemBuf: Uint8Array,
    witnessBuf: Uint8Array,
  ): Promise<boolean> {
    const inArgs = [constraintSystemBuf, witnessBuf]
    const outTypes: OutputType[] = [BoolDeserializer()]
    const result = await this.callNative("acir_prove_and_verify_ultra_honk", inArgs, outTypes)
    return result[0]
  }

  async acirProveAndVerifyMegaHonk(
    constraintSystemBuf: Uint8Array,
    witnessBuf: Uint8Array,
  ): Promise<boolean> {
    const inArgs = [constraintSystemBuf, witnessBuf]
    const outTypes: OutputType[] = [BoolDeserializer()]
    const result = await this.callNative("acir_prove_and_verify_mega_honk", inArgs, outTypes)
    return result[0]
  }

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
    const inArgs = [ivcInputsBuf]
    const outTypes: OutputType[] = [RawBufferDeserializer(), RawBufferDeserializer()]

    console.log(`[BarretenbergApiNative] 🔽 Calling native bridge (BBNative.callNativeFunction)...`)
    const startTime = Date.now()
    const result = await this.callNative("acir_prove_aztec_client", inArgs, outTypes)
    const duration = Date.now() - startTime
    console.log(`[BarretenbergApiNative] ✅ Native bridge returned after ${duration}ms`)

    return result as any
  }

  // OPTIMIZED: Pass compressed data to native, let Rust handle decompression
  async acirProveAztecClientCompressed(
    ivcInputsCompressedBuf: Uint8Array,
  ): Promise<[Uint8Array, Uint8Array]> {
    console.log(
      `[BarretenbergApiNative] 🚀 acirProveAztecClientCompressed called with ${ivcInputsCompressedBuf.length} bytes (COMPRESSED!)`,
    )
    const inArgs = [ivcInputsCompressedBuf]
    const outTypes: OutputType[] = [RawBufferDeserializer(), RawBufferDeserializer()]

    console.log(`[BarretenbergApiNative] 🔽 Calling native bridge with COMPRESSED data...`)
    const startTime = Date.now()
    const result = await this.callNative("acir_prove_aztec_client_compressed", inArgs, outTypes)
    const duration = Date.now() - startTime
    console.log(
      `[BarretenbergApiNative] ✅ Native bridge (with decompression) returned after ${duration}ms`,
    )

    return result as any
  }

  async acirVerifyAztecClient(proofBuf: Uint8Array, vkBuf: Uint8Array): Promise<boolean> {
    const inArgs = [proofBuf, vkBuf]
    const outTypes: OutputType[] = [BoolDeserializer()]
    const result = await this.callNative("acir_verify_aztec_client", inArgs, outTypes)
    return result[0]
  }

  async acirLoadVerificationKey(acirComposerPtr: Ptr, vkBuf: Uint8Array): Promise<void> {
    const inArgs = [acirComposerPtr, vkBuf]
    const outTypes: OutputType[] = []
    await this.callNative("acir_load_verification_key", inArgs, outTypes)
    return
  }

  async acirInitVerificationKey(acirComposerPtr: Ptr): Promise<void> {
    const inArgs = [acirComposerPtr]
    const outTypes: OutputType[] = []
    await this.callNative("acir_init_verification_key", inArgs, outTypes)
    return
  }

  async acirGetVerificationKey(acirComposerPtr: Ptr): Promise<Uint8Array> {
    const inArgs = [acirComposerPtr]
    const outTypes: OutputType[] = [RawBufferDeserializer()]
    const result = await this.callNative("acir_get_verification_key", inArgs, outTypes)
    return result[0]
  }

  async acirGetProvingKey(
    acirComposerPtr: Ptr,
    acirVec: Uint8Array,
    recursive: boolean,
  ): Promise<Uint8Array> {
    const inArgs = [acirComposerPtr, acirVec, recursive]
    const outTypes: OutputType[] = [RawBufferDeserializer()]
    const result = await this.callNative("acir_get_proving_key", inArgs, outTypes)
    return result[0]
  }

  async acirVerifyProof(acirComposerPtr: Ptr, proofBuf: Uint8Array): Promise<boolean> {
    const inArgs = [acirComposerPtr, proofBuf]
    const outTypes: OutputType[] = [BoolDeserializer()]
    const result = await this.callNative("acir_verify_proof", inArgs, outTypes)
    return result[0]
  }

  async acirGetSolidityVerifier(acirComposerPtr: Ptr): Promise<string> {
    const inArgs = [acirComposerPtr]
    const outTypes: OutputType[] = [StringDeserializer()]
    const result = await this.callNative("acir_get_solidity_verifier", inArgs, outTypes)
    return result[0]
  }

  async acirHonkSolidityVerifier(proofBuf: Uint8Array, vkBuf: Uint8Array): Promise<string> {
    const inArgs = [proofBuf, vkBuf]
    const outTypes: OutputType[] = [StringDeserializer()]
    const result = await this.callNative("acir_honk_solidity_verifier", inArgs, outTypes)
    return result[0]
  }

  async acirSerializeProofIntoFields(
    acirComposerPtr: Ptr,
    proofBuf: Uint8Array,
    numInnerPublicInputs: number,
  ): Promise<Fr[]> {
    const inArgs = [acirComposerPtr, proofBuf, numInnerPublicInputs]
    const outTypes: OutputType[] = [VectorDeserializer(Fr)]
    const result = await this.callNative("acir_serialize_proof_into_fields", inArgs, outTypes)
    return result[0]
  }

  async acirSerializeVerificationKeyIntoFields(acirComposerPtr: Ptr): Promise<[Fr[], Fr]> {
    const inArgs = [acirComposerPtr]
    const outTypes: OutputType[] = [VectorDeserializer(Fr), Fr]
    const result = await this.callNative(
      "acir_serialize_verification_key_into_fields",
      inArgs,
      outTypes,
    )
    return result as any
  }

  async acirProveUltraHonk(
    acirVec: Uint8Array,
    witnessVec: Uint8Array,
    onProgress?: (progress: number) => void,
  ): Promise<Uint8Array> {
    const inArgs = [acirVec, witnessVec]
    const outTypes: OutputType[] = [RawBufferDeserializer()]

    // Use progress callback if available and provided
    if (onProgress && nativeModule?.callNativeFunctionWithProgress) {
      const serializedArgs = inArgs.map(serializeForNative)
      const bridgeArgs = serializedArgs.map((arg) => Array.from(arg))
      const result = await nativeModule.callNativeFunctionWithProgress(
        "acir_prove_ultra_honk",
        bridgeArgs,
        onProgress,
      )
      // Convert result array back to Uint8Array
      const resultBuffer = Array.isArray(result) ? new Uint8Array(result) : result
      return outTypes[0].fromBuffer(resultBuffer)
    }

    const result = await this.callNative("acir_prove_ultra_honk", inArgs, outTypes)
    return result[0]
  }

  async acirProveUltraKeccakHonk(acirVec: Uint8Array, witnessVec: Uint8Array): Promise<Uint8Array> {
    const inArgs = [acirVec, witnessVec]
    const outTypes: OutputType[] = [RawBufferDeserializer()]
    const result = await this.callNative("acir_prove_ultra_keccak_honk", inArgs, outTypes)
    return result[0]
  }

  async acirProveUltraKeccakZkHonk(
    acirVec: Uint8Array,
    witnessVec: Uint8Array,
  ): Promise<Uint8Array> {
    const inArgs = [acirVec, witnessVec]
    const outTypes: OutputType[] = [RawBufferDeserializer()]
    const result = await this.callNative("acir_prove_ultra_keccak_zk_honk", inArgs, outTypes)
    return result[0]
  }

  async acirProveUltraStarknetHonk(
    acirVec: Uint8Array,
    witnessVec: Uint8Array,
  ): Promise<Uint8Array> {
    const inArgs = [acirVec, witnessVec]
    const outTypes: OutputType[] = [RawBufferDeserializer()]
    const result = await this.callNative("acir_prove_ultra_starknet_honk", inArgs, outTypes)
    return result[0]
  }

  async acirProveUltraStarknetZkHonk(
    acirVec: Uint8Array,
    witnessVec: Uint8Array,
  ): Promise<Uint8Array> {
    const inArgs = [acirVec, witnessVec]
    const outTypes: OutputType[] = [RawBufferDeserializer()]
    const result = await this.callNative("acir_prove_ultra_starknet_zk_honk", inArgs, outTypes)
    return result[0]
  }

  async acirVerifyUltraHonk(proofBuf: Uint8Array, vkBuf: Uint8Array): Promise<boolean> {
    const inArgs = [proofBuf, vkBuf]
    const outTypes: OutputType[] = [BoolDeserializer()]
    const result = await this.callNative("acir_verify_ultra_honk", inArgs, outTypes)
    return result[0]
  }

  async acirVerifyUltraKeccakHonk(proofBuf: Uint8Array, vkBuf: Uint8Array): Promise<boolean> {
    const inArgs = [proofBuf, vkBuf]
    const outTypes: OutputType[] = [BoolDeserializer()]
    const result = await this.callNative("acir_verify_ultra_keccak_honk", inArgs, outTypes)
    return result[0]
  }

  async acirVerifyUltraKeccakZkHonk(proofBuf: Uint8Array, vkBuf: Uint8Array): Promise<boolean> {
    const inArgs = [proofBuf, vkBuf]
    const outTypes: OutputType[] = [BoolDeserializer()]
    const result = await this.callNative("acir_verify_ultra_keccak_zk_honk", inArgs, outTypes)
    return result[0]
  }

  async acirVerifyUltraStarknetHonk(proofBuf: Uint8Array, vkBuf: Uint8Array): Promise<boolean> {
    const inArgs = [proofBuf, vkBuf]
    const outTypes: OutputType[] = [BoolDeserializer()]
    const result = await this.callNative("acir_verify_ultra_starknet_honk", inArgs, outTypes)
    return result[0]
  }

  async acirVerifyUltraStarknetZkHonk(proofBuf: Uint8Array, vkBuf: Uint8Array): Promise<boolean> {
    const inArgs = [proofBuf, vkBuf]
    const outTypes: OutputType[] = [BoolDeserializer()]
    const result = await this.callNative("acir_verify_ultra_starknet_zk_honk", inArgs, outTypes)
    return result[0]
  }

  async acirWriteVkUltraHonk(acirVec: Uint8Array): Promise<Uint8Array> {
    const inArgs = [acirVec]
    const outTypes: OutputType[] = [RawBufferDeserializer()]
    const result = await this.callNative("acir_write_vk_ultra_honk", inArgs, outTypes)
    return result[0]
  }

  async acirWriteVkUltraKeccakHonk(acirVec: Uint8Array): Promise<Uint8Array> {
    const inArgs = [acirVec]
    const outTypes: OutputType[] = [RawBufferDeserializer()]
    const result = await this.callNative("acir_write_vk_ultra_keccak_honk", inArgs, outTypes)
    return result[0]
  }

  async acirWriteVkUltraKeccakZkHonk(acirVec: Uint8Array): Promise<Uint8Array> {
    const inArgs = [acirVec]
    const outTypes: OutputType[] = [RawBufferDeserializer()]
    const result = await this.callNative("acir_write_vk_ultra_keccak_zk_honk", inArgs, outTypes)
    return result[0]
  }

  async acirWriteVkUltraStarknetHonk(acirVec: Uint8Array): Promise<Uint8Array> {
    const inArgs = [acirVec]
    const outTypes: OutputType[] = [RawBufferDeserializer()]
    const result = await this.callNative("acir_write_vk_ultra_starknet_honk", inArgs, outTypes)
    return result[0]
  }

  async acirWriteVkUltraStarknetZkHonk(acirVec: Uint8Array): Promise<Uint8Array> {
    const inArgs = [acirVec]
    const outTypes: OutputType[] = [RawBufferDeserializer()]
    const result = await this.callNative("acir_write_vk_ultra_starknet_zk_honk", inArgs, outTypes)
    return result[0]
  }

  async acirProofAsFieldsUltraHonk(proofBuf: Uint8Array): Promise<Fr[]> {
    const inArgs = [proofBuf]
    const outTypes: OutputType[] = [VectorDeserializer(Fr)]
    const result = await this.callNative("acir_proof_as_fields_ultra_honk", inArgs, outTypes)
    return result[0]
  }

  async acirVkAsFieldsUltraHonk(vkBuf: Uint8Array): Promise<Fr[]> {
    const inArgs = [vkBuf]
    const outTypes: OutputType[] = [VectorDeserializer(Fr)]
    const result = await this.callNative("acir_vk_as_fields_ultra_honk", inArgs, outTypes)
    return result[0]
  }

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
    // Pass raw bytes directly (no length prefix needed - bb_rs passes pointer directly to C++)
    const input = Array.from(vkBuf) // Convert Uint8Array to number[] for Swift

    if (!nativeModule) {
      throw new Error(
        "Barretenberg native module not available. Make sure bb-swift is properly linked.",
      )
    }

    // Call Swift -> bb_rs -> C++
    // Output from bb_rs already has length prefix stripped
    const result = await nativeModule.callNativeFunction("acir_vk_as_fields_mega_honk", [input])

    // console.log("result length: ", result.length)
    // console.log("result type: ", typeof result)
    // console.log("result is array: ", Array.isArray(result))
    // console.log("result[0] type: ", typeof result[0])
    // console.log("result[0] is array: ", Array.isArray(result[0]))
    // console.log("result[0] length: ", result[0].length)
    // console.log("result[0] first few bytes: ", result[0].slice(0, 10))

    const resultBuf = new Uint8Array(result)
    // console.log("resultBuf len: ", resultBuf.length)

    // Read 4-byte count (big-endian)
    const count = new DataView(resultBuf.buffer, resultBuf.byteOffset, 4).getUint32(0, false)
    // console.log("count: ", count)

    //Result is clean Vec<u8> from bb_rs, parse as vector of Fr (32 bytes each)

    // const frs: Fr[] = []
    // for (let i = 0; i < resultBuf.length; i += 32) {
    //   frs.push(Fr.fromBuffer(resultBuf.slice(i, i + 32)))
    // }

    const frs: Fr[] = []
    for (let i = 0; i < count; i++) {
      const offset = 4 + i * 32
      frs.push(Fr.fromBuffer(resultBuf.slice(offset, offset + 32)))
    }
    // console.log("frs length: ", frs.length)
    // console.log("frs first few bytes: ", frs.slice(0, 10))
    return frs
    // const outTypes: OutputType[] = [VectorDeserializer(Fr)]
    // const wrappedResult = [new Uint8Array(result)]
    // const out = wrappedResult.map((r, i) => outTypes[i].fromBuffer(r))
    // return out[0]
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
    const inArgs = [ivcInputsBuf]
    const outTypes: OutputType[] = [RawBufferDeserializer()]
    const result = await this.callNative("acir_gates_aztec_client", inArgs, outTypes)
    return result[0]
  }
}
