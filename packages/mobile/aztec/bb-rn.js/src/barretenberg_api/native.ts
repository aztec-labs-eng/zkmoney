import { Fr, Point, Buffer32 } from "../types/index.js"
import { NativeModules } from "react-native"

// Initialize JSI module
try {
  const BBNativeJSI = NativeModules.BBNativeJSI
  if (BBNativeJSI) {
    BBNativeJSI.install()
    console.log("[native.ts] ✅ BBNativeJSI installed")
  } else {
    console.error("[native.ts] ❌ BBNativeJSI not found!")
  }
} catch (error) {
  console.error("[native.ts] ❌ Error during JSI initialization:", error)
  if (error instanceof Error) {
    console.error("[native.ts]    Error message:", error.message)
    console.error("[native.ts]    Error stack:", error.stack)
  }
}

// JSI bridge reference (zero-copy ArrayBuffer bridge)
const jsi = (globalThis as any).__bbnative
console.log("[native.ts]    JSI bridge available:", jsi ? "✅ YES" : "❌ NO")

export class BarretenbergApiNative {
  async pedersenCommit(inputsBuffer: Fr[], ctxIndex: number): Promise<Point> {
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

  async pedersenHash(inputsBuffer: Fr[], hashIndex: number): Promise<Fr> {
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

  async pedersenHashes(inputsBuffer: Fr[], hashIndex: number): Promise<Fr> {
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

  async pedersenHashBuffer(inputBuffer: Uint8Array, hashIndex: number): Promise<Fr> {
    const { buffer, byteOffset, byteLength } = inputBuffer
    const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)

    const resultAB = await jsi.pedersenHashBuffer(inputAB, hashIndex)
    return Fr.fromBuffer(Buffer.from(new Uint8Array(resultAB)))
  }

  async poseidon2Hash(inputsBuffer: Fr[]): Promise<Fr> {
    const inputBytes = new Uint8Array(inputsBuffer.length * 32)
    for (let i = 0; i < inputsBuffer.length; i++) {
      inputBytes.set(inputsBuffer[i].toBuffer(), i * 32)
    }
    const { buffer, byteOffset, byteLength } = inputBytes
    const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)
    const resultAB = await jsi.poseidon2Hash(inputAB)
    return Fr.fromBuffer(Buffer.from(new Uint8Array(resultAB)))
  }

  async poseidon2Hashes(inputsBuffer: Fr[]): Promise<Fr> {
    const inputBytes = new Uint8Array(inputsBuffer.length * 32)
    for (let i = 0; i < inputsBuffer.length; i++) {
      inputBytes.set(inputsBuffer[i].toBuffer(), i * 32)
    }
    const { buffer, byteOffset, byteLength } = inputBytes
    const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)
    const resultAB = await jsi.poseidon2Hashes(inputAB)
    return Fr.fromBuffer(Buffer.from(new Uint8Array(resultAB)))
  }

  async poseidon2Permutation(inputsBuffer: Fr[]): Promise<Fr[]> {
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

  async poseidon2HashAccumulate(inputsBuffer: Fr[]): Promise<Fr> {
    // Note: This uses poseidon2Hash internally, no separate JSI binding needed
    return this.poseidon2Hash(inputsBuffer)
  }

  async blake2s(data: Uint8Array): Promise<Buffer32> {
    const { buffer, byteOffset, byteLength } = data
    const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)
    const resultAB = await jsi.blake2s(inputAB)
    return Buffer32.fromBuffer(Buffer.from(new Uint8Array(resultAB)))
  }

  async blake2sToField(data: Uint8Array): Promise<Fr> {
    const { buffer, byteOffset, byteLength } = data
    const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)
    const resultAB = await jsi.blake2sToField(inputAB)
    return Fr.fromBuffer(Buffer.from(new Uint8Array(resultAB)))
  }

  async aesEncryptBufferCbc(
    input: Uint8Array,
    iv: Uint8Array,
    key: Uint8Array,
    length: number,
  ): Promise<Uint8Array> {
    const { buffer: buf1, byteOffset: off1, byteLength: len1 } = input
    const inputAB = buf1.slice(off1, off1 + len1)
    const { buffer: buf2, byteOffset: off2, byteLength: len2 } = iv
    const ivAB = buf2.slice(off2, off2 + len2)
    const { buffer: buf3, byteOffset: off3, byteLength: len3 } = key
    const keyAB = buf3.slice(off3, off3 + len3)
    const resultAB = await jsi.aesEncryptBufferCbc(inputAB, ivAB, keyAB)
    return new Uint8Array(resultAB)
  }

  async aesDecryptBufferCbc(
    input: Uint8Array,
    iv: Uint8Array,
    key: Uint8Array,
    length: number,
  ): Promise<Uint8Array> {
    const { buffer: buf1, byteOffset: off1, byteLength: len1 } = input
    const inputAB = buf1.slice(off1, off1 + len1)
    const { buffer: buf2, byteOffset: off2, byteLength: len2 } = iv
    const ivAB = buf2.slice(off2, off2 + len2)
    const { buffer: buf3, byteOffset: off3, byteLength: len3 } = key
    const keyAB = buf3.slice(off3, off3 + len3)
    const resultAB = await jsi.aesDecryptBufferCbc(inputAB, ivAB, keyAB)
    return new Uint8Array(resultAB)
  }

  // MARK: BN254 Functions
  async bn254FrSqrt(fr: Uint8Array): Promise<Uint8Array> {
    const { buffer, byteOffset, byteLength } = fr
    const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)
    const resultAB = await jsi.bn254FrSqrt(inputAB)
    return new Uint8Array(resultAB)
  }

  // MARK: Grumpkin Functions
  async eccGrumpkinMul(point: Buffer, scalar: Uint8Array): Promise<Uint8Array> {
    const { buffer: buf1, byteOffset: off1, byteLength: len1 } = point
    const pointAB = buf1.slice(off1, off1 + len1)
    const { buffer: buf2, byteOffset: off2, byteLength: len2 } = scalar
    const scalarAB = buf2.slice(off2, off2 + len2)
    const resultAB = await jsi.eccGrumpkinMul(pointAB, scalarAB)
    return new Uint8Array(resultAB)
  }

  async eccGrumpkinAdd(point1: Buffer, point2: Buffer): Promise<Uint8Array> {
    const { buffer: buf1, byteOffset: off1, byteLength: len1 } = point1
    const point1AB = buf1.slice(off1, off1 + len1)
    const { buffer: buf2, byteOffset: off2, byteLength: len2 } = point2
    const point2AB = buf2.slice(off2, off2 + len2)
    const resultAB = await jsi.eccGrumpkinAdd(point1AB, point2AB)
    return new Uint8Array(resultAB)
  }

  async eccGrumpkinBatchMul(
    points: Buffer,
    scalars: Uint8Array,
    length: number,
  ): Promise<Uint8Array> {
    const { buffer: buf1, byteOffset: off1, byteLength: len1 } = points
    const pointsAB = buf1.slice(off1, off1 + len1)
    const { buffer: buf2, byteOffset: off2, byteLength: len2 } = scalars
    const scalarsAB = buf2.slice(off2, off2 + len2)
    const resultAB = await jsi.eccGrumpkinBatchMul(pointsAB, scalarsAB, length)
    return new Uint8Array(resultAB)
  }

  async eccGrumpkinGetRandomScalarModCircuitModulus(): Promise<Uint8Array> {
    const resultAB = await jsi.eccGrumpkinGetRandomScalarModCircuitModulus()
    return new Uint8Array(resultAB)
  }

  async eccGrumpkinReduce512BufferModCircuitModulus(uint512Buf: Uint8Array): Promise<Uint8Array> {
    const { buffer, byteOffset, byteLength } = uint512Buf
    const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)
    const resultAB = await jsi.eccGrumpkinReduce512BufferModCircuitModulus(inputAB)
    return new Uint8Array(resultAB)
  }

  // MARK: ECDSA Functions
  async ecdsaComputePublicKey(privateKey: Uint8Array): Promise<Uint8Array> {
    const { buffer, byteOffset, byteLength } = privateKey
    const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)
    const resultAB = await jsi.ecdsaComputePublicKey(inputAB)
    return new Uint8Array(resultAB)
  }

  async ecdsaConstructSignature(msg: Uint8Array, privateKey: Uint8Array): Promise<Uint8Array> {
    const { buffer: buf1, byteOffset: off1, byteLength: len1 } = msg
    const msgAB = buf1.slice(off1, off1 + len1)
    const { buffer: buf2, byteOffset: off2, byteLength: len2 } = privateKey
    const keyAB = buf2.slice(off2, off2 + len2)
    const resultAB = await jsi.ecdsaConstructSignature(msgAB, keyAB)
    return new Uint8Array(resultAB)
  }

  async ecdsaRecoverPublicKey(
    msg: Uint8Array,
    sigR: Uint8Array,
    sigS: Uint8Array,
    sigV: Uint8Array,
  ): Promise<Uint8Array> {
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

  async ecdsaVerifySignature(
    msg: Uint8Array,
    publicKey: Uint8Array,
    sigR: Uint8Array,
    sigS: Uint8Array,
    sigV: Uint8Array,
  ): Promise<boolean> {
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

  // MARK: Schnorr Functions
  async schnorrComputePublicKey(privateKey: Uint8Array): Promise<Uint8Array> {
    const { buffer, byteOffset, byteLength } = privateKey
    const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)
    const resultAB = await jsi.schnorrComputePublicKey(inputAB)
    return new Uint8Array(resultAB)
  }

  async schnorrConstructSignature(msg: Uint8Array, privateKey: Uint8Array): Promise<Uint8Array> {
    const { buffer: buf1, byteOffset: off1, byteLength: len1 } = msg
    const msgAB = buf1.slice(off1, off1 + len1)
    const { buffer: buf2, byteOffset: off2, byteLength: len2 } = privateKey
    const keyAB = buf2.slice(off2, off2 + len2)
    const resultAB = await jsi.schnorrConstructSignature(msgAB, keyAB)
    return new Uint8Array(resultAB)
  }

  async schnorrVerifySignature(
    msg: Uint8Array,
    publicKey: Uint8Array,
    sigS: Uint8Array,
    sigE: Uint8Array,
  ): Promise<boolean> {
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

  // MARK: Secp256k1 Functions
  async eccSecp256k1Mul(point: Uint8Array, scalar: Uint8Array): Promise<Uint8Array> {
    const { buffer: buf1, byteOffset: off1, byteLength: len1 } = point
    const pointAB = buf1.slice(off1, off1 + len1)
    const { buffer: buf2, byteOffset: off2, byteLength: len2 } = scalar
    const scalarAB = buf2.slice(off2, off2 + len2)
    const resultAB = await jsi.eccSecp256k1Mul(pointAB, scalarAB)
    return new Uint8Array(resultAB)
  }

  async eccSecp256k1GetRandomScalarModCircuitModulus(): Promise<Uint8Array> {
    const resultAB = await jsi.eccSecp256k1GetRandomScalarModCircuitModulus()
    return new Uint8Array(resultAB)
  }

  async eccSecp256k1Reduce512BufferModCircuitModulus(uint512Buf: Uint8Array): Promise<Uint8Array> {
    const { buffer, byteOffset, byteLength } = uint512Buf
    const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)
    const resultAB = await jsi.eccSecp256k1Reduce512BufferModCircuitModulus(inputAB)
    return new Uint8Array(resultAB)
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

    const { buffer: buf1, byteOffset: off1, byteLength: len1 } = pointsBuf
    const pointsAB = buf1.slice(off1, off1 + len1)
    const { buffer: buf2, byteOffset: off2, byteLength: len2 } = g2PointBuf
    const g2PointAB = buf2.slice(off2, off2 + len2)

    jsi.srsInitSrs(pointsAB, numPoints, g2PointAB)

    const tEnd = Date.now()
    console.log(`[BarretenbergApiNative][Perf][SRS] srsInitSrs total=${tEnd - tStart}ms`)
  }

  async srsInitGrumpkinSrs(pointsBuf: Uint8Array, numPoints: number): Promise<void> {
    console.log(
      `[BarretenbergApiNative][Perf][SRS] srsInitGrumpkinSrs args: g1=${(pointsBuf.length / 1024 / 1024).toFixed(2)}MB numPoints=${numPoints}`,
    )
    const tStart = Date.now()

    const { buffer, byteOffset, byteLength } = pointsBuf
    const pointsAB = buffer.slice(byteOffset, byteOffset + byteLength)

    jsi.srsInitGrumpkinSrs(pointsAB, numPoints)

    const tEnd = Date.now()
    console.log(`[BarretenbergApiNative][Perf][SRS] srsInitGrumpkinSrs total=${tEnd - tStart}ms`)
  }

  /**
   * Initialize BN254 SRS from bundled .local file (FAST - no network!)
   * This eliminates 4.5+ seconds of network download on first run
   * @param bundlePath - Path to bn254.local in app bundle
   * @param numPoints - Number of points to use
   */
  async srsInitSrsFromBundle(bundlePath: string, numPoints: number): Promise<void> {
    const tStart = Date.now()
    jsi.srsInitSrsFromBundle(bundlePath, numPoints)
    const tEnd = Date.now()
    console.log(
      `[BarretenbergApiNative][Perf][SRS] ✅ srsInitSrsFromBundle total=${tEnd - tStart}ms`,
    )
  }

  /**
   * Initialize Grumpkin SRS from bundled .local file (FAST - no network!)
   * This eliminates network download time
   * @param bundlePath - Path to grumpkin.local in app bundle
   * @param numPoints - Number of points to use
   */
  async srsInitGrumpkinSrsFromBundle(bundlePath: string, numPoints: number): Promise<void> {
    const tStart = Date.now()
    jsi.srsInitGrumpkinSrsFromBundle(bundlePath, numPoints)
    const tEnd = Date.now()
    console.log(
      `[BarretenbergApiNative][Perf][SRS] ✅ srsInitGrumpkinSrsFromBundle total=${tEnd - tStart}ms`,
    )
  }

  async acirProveAztecClient(ivcInputsBuf: Uint8Array): Promise<[Uint8Array, Uint8Array]> {
    console.log(
      `[BarretenbergApiNative] acirProveAztecClient called with ${ivcInputsBuf.length} bytes`,
    )
    const startTime = Date.now()

    const { buffer, byteOffset, byteLength } = ivcInputsBuf
    const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)

    const [proofAB, vkAB] = await jsi.acirProveAztecClient(inputAB)

    const duration = Date.now() - startTime
    console.log(`[BarretenbergApiNative] ✅ acirProveAztecClient returned after ${duration}ms`)

    return [new Uint8Array(proofAB), new Uint8Array(vkAB)]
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
    console.log(`[BarretenbergApiNative] 🚀 acirProveAztecClientV2 (native witness processing)`)
    const startTime = Date.now()

    const { buffer, byteOffset, byteLength } = rawStepsMsgpack
    const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)

    const [proofAB, vkAB] = await jsi.acirProveAztecClientV2(inputAB)

    const duration = Date.now() - startTime
    console.log(`[BarretenbergApiNative] ✅ acirProveAztecClientV2 returned after ${duration}ms`)

    return [new Uint8Array(proofAB), new Uint8Array(vkAB)]
  }

  async acirVkAsFieldsMegaHonk(vkBuf: Uint8Array): Promise<Fr[]> {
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

  async acirGatesAztecClient(ivcInputsBuf: Uint8Array): Promise<Uint8Array> {
    console.log(
      `[BarretenbergApiNative] acirGatesAztecClient called with ${ivcInputsBuf.length} bytes`,
    )
    const startTime = Date.now()

    const { buffer, byteOffset, byteLength } = ivcInputsBuf
    const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)

    const gatesAB = await jsi.acirGatesAztecClient(inputAB)

    const duration = Date.now() - startTime
    console.log(`[BarretenbergApiNative] ✅ acirGatesAztecClient returned after ${duration}ms`)

    return new Uint8Array(gatesAB)
  }
}
