// import {
//   BufferDeserializer,
//   NumberDeserializer,
//   VectorDeserializer,
//   BoolDeserializer,
//   StringDeserializer,
//   OutputType,
// } from "../serialize/index.js"
// import { Fr, Point, Buffer32, Ptr } from "../types/index.js"

// // Raw buffer deserializer for CLI tester (no length prefix)
// function RawBufferDeserializer(): OutputType {
//   return {
//     fromBuffer: (buf: any) => {
//       // Return the buffer as-is, no length prefix
//       if (buf instanceof Buffer) return buf
//       if (buf instanceof Uint8Array) return Buffer.from(buf)
//       // If it's a BufferReader, read all remaining bytes
//       if (buf.buffer) return Buffer.from(buf.buffer.slice(buf.index))
//       return buf
//     },
//   }
// }

// export class BarretenbergApiSyncTest {
//   constructor() {}

//   private callCLISync(functionName: string, inArgs: any[], outTypes: OutputType[]): any[] {
//     const { spawnSync } = require("child_process")
//     const path = require("path")

//     try {
//       // Convert arguments to raw buffers (no length prefixes for CLI tester)
//       const serializedArgs = inArgs.map((arg: any) => {
//         // For objects with toBuffer(), call it directly
//         if (arg && typeof arg.toBuffer === "function") {
//           return arg.toBuffer()
//         }
//         // For arrays of Fr/Point, concatenate buffers directly (NO vector serialization)
//         // The C++ layer expects raw concatenated Fr elements (each 32 bytes)
//         if (Array.isArray(arg)) {
//           const buffers = arg.map((item: any) =>
//             item && typeof item.toBuffer === "function" ? item.toBuffer() : item,
//           )
//           // Concatenate all buffers without length prefix
//           return Buffer.concat(buffers)
//         }
//         // For primitives
//         if (typeof arg === "number") {
//           const buf = Buffer.allocUnsafe(4)
//           buf.writeUInt32BE(arg, 0)
//           return buf
//         }
//         if (typeof arg === "boolean") {
//           return Buffer.from([arg ? 1 : 0])
//         }
//         // For Uint8Array/Buffer, use as-is
//         return arg
//       })

//       const base64Args = serializedArgs.map((arg: any) => {
//         if (arg instanceof Uint8Array) {
//           return Buffer.from(arg).toString("base64")
//         } else if (Buffer.isBuffer(arg)) {
//           return arg.toString("base64")
//         } else {
//           const buffer = Buffer.from(JSON.stringify(arg))
//           return buffer.toString("base64")
//         }
//       })

//       const request = {
//         functionName: functionName,
//         args: base64Args,
//       }

//       // __dirname points to: packages/mobile/bb-rn.js/dest/barretenberg_api
//       // For now, use absolute path - TODO: fix relative path resolution
//       const bbSwiftPath = "/Users/jack-sw/codes/obsidion/obsidion-wallet/packages/mobile/bb-swift"
//       const requestJson = JSON.stringify(request)

//       // Debug: log argument sizes
//       console.log(
//         `[CLI Debug] ${functionName}: ${serializedArgs
//           .map((arg: any) => {
//             if (arg instanceof Uint8Array || Buffer.isBuffer(arg)) {
//               return `${arg.length} bytes`
//             }
//             return typeof arg
//           })
//           .join(", ")}`,
//       )

//       // Use spawnSync instead of execSync for better control
//       // Use full path to swift to work in Jest environment
//       const fs = require("fs")

//       // Verify bb-swift path exists
//       if (!fs.existsSync(bbSwiftPath)) {
//         throw new Error(`bb-swift path does not exist: ${bbSwiftPath}`)
//       }

//       const result = spawnSync("/usr/bin/swift", ["run", "bb-cli-tester"], {
//         cwd: bbSwiftPath,
//         input: requestJson,
//         encoding: "utf8",
//         stdio: ["pipe", "pipe", "pipe"],
//         timeout: 30000,
//         env: {
//           ...process.env,
//           BBSWIFT_USE_LOCAL_BUILD: "1",
//           PATH: process.env.PATH || "/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin",
//           HOME: process.env.HOME,
//         },
//       })

//       if (result.error) {
//         throw new Error(
//           `Spawn error: ${result.error.message}. CWD: ${bbSwiftPath}, Swift exists: ${fs.existsSync("/usr/bin/swift")}`,
//         )
//       }

//       if (result.status !== 0) {
//         // Try to parse error from stdout (CLI tester writes error JSON there)
//         let errorMsg = result.stderr || "Unknown error"
//         try {
//           const errorResponse = JSON.parse(result.stdout || "{}")
//           if (errorResponse.error) {
//             errorMsg = errorResponse.error
//           }
//         } catch (e) {
//           // If can't parse JSON, use stderr
//         }
//         throw new Error(
//           `Swift process exited with code ${result.status}: ${errorMsg}\nStdout: ${result.stdout}\nStderr: ${result.stderr}`,
//         )
//       }

//       const output = result.stdout

//       const response = JSON.parse(output.trim())

//       if (response.error) {
//         throw new Error(`CLI Error: ${response.error}`)
//       }

//       if (!response.result) {
//         return []
//       }

//       const resultBuffer = Buffer.from(response.result, "base64")

//       if (outTypes.length === 0) {
//         return []
//       } else if (outTypes.length === 1) {
//         // For CLI tester, results are raw buffers without length prefixes
//         // Deserialize using the provided type's fromBuffer method
//         return [outTypes[0].fromBuffer(resultBuffer)]
//       } else {
//         // For multiple outputs, deserialize each one
//         // TODO: Need to implement multi-output handling if needed
//         return [outTypes[0].fromBuffer(resultBuffer)]
//       }
//     } catch (error) {
//       throw new Error(`CLI call failed for ${functionName}: ${error.message}`)
//     }
//   }

//   async pedersenCommit(inputsBuffer: Fr[], ctxIndex: number): Promise<Point> {
//     const inArgs = [inputsBuffer, ctxIndex]
//     const outTypes: OutputType[] = [Point]
//     const result = this.callCLISync("pedersen_commit", inArgs, outTypes)
//     return result[0]
//   }

//   async pedersenHash(inputsBuffer: Fr[], hashIndex: number): Promise<Fr> {
//     const inArgs = [inputsBuffer, hashIndex]
//     const outTypes: OutputType[] = [Fr]
//     const result = this.callCLISync("pedersen_hash", inArgs, outTypes)
//     return result[0]
//   }

//   async pedersenHashes(inputsBuffer: Fr[], hashIndex: number): Promise<Fr> {
//     const inArgs = [inputsBuffer, hashIndex]
//     const outTypes: OutputType[] = [Fr]
//     const result = this.callCLISync("pedersen_hashes", inArgs, outTypes)
//     return result[0]
//   }

//   async pedersenHashBuffer(inputBuffer: Uint8Array, hashIndex: number): Promise<Fr> {
//     const inArgs = [inputBuffer, hashIndex]
//     const outTypes: OutputType[] = [Fr]
//     const result = this.callCLISync("pedersen_hash_buffer", inArgs, outTypes)
//     return result[0]
//   }

//   async poseidon2Hash(inputsBuffer: Fr[]): Promise<Fr> {
//     const inArgs = [inputsBuffer]
//     const outTypes: OutputType[] = [Fr]
//     const result = this.callCLISync("poseidon2_hash", inArgs, outTypes)
//     return result[0]
//   }

//   async poseidon2Hashes(inputsBuffer: Fr[]): Promise<Fr> {
//     const inArgs = [inputsBuffer]
//     const outTypes: OutputType[] = [Fr]
//     const result = this.callCLISync("poseidon2_hashes", inArgs, outTypes)
//     return result[0]
//   }

//   async poseidon2Permutation(inputsBuffer: Fr[]): Promise<Fr[]> {
//     const inArgs = [inputsBuffer]
//     const outTypes: OutputType[] = [VectorDeserializer(Fr)]
//     const result = this.callCLISync("poseidon2_permutation", inArgs, outTypes)
//     return result[0]
//   }

//   async poseidon2HashAccumulate(inputsBuffer: Fr[]): Promise<Fr> {
//     const inArgs = [inputsBuffer]
//     const outTypes: OutputType[] = [Fr]
//     const result = this.callCLISync("poseidon2_hash_accumulate", inArgs, outTypes)
//     return result[0]
//   }

//   async blake2s(data: Uint8Array): Promise<Buffer32> {
//     const inArgs = [data]
//     const outTypes: OutputType[] = [Buffer32]
//     const result = this.callCLISync("blake2s", inArgs, outTypes)
//     return result[0]
//   }

//   async blake2sToField(data: Uint8Array): Promise<Fr> {
//     const inArgs = [data]
//     const outTypes: OutputType[] = [Fr]
//     const result = this.callCLISync("blake2s_to_field_", inArgs, outTypes)
//     return result[0]
//   }

//   async bn254FrSqrt(fr: Uint8Array): Promise<Uint8Array> {
//     const inArgs = [fr]
//     const outTypes: OutputType[] = [RawBufferDeserializer()]
//     const result = this.callCLISync("bn254_fr_sqrt", inArgs, outTypes)
//     return result[0]
//   }

//   async aesEncryptBufferCbc(
//     input: Uint8Array,
//     iv: Uint8Array,
//     key: Uint8Array,
//     length: number,
//   ): Promise<Uint8Array> {
//     const inArgs = [input, iv, key, length]
//     const outTypes: OutputType[] = [RawBufferDeserializer()]
//     const result = this.callCLISync("aes_encrypt_buffer_cbc", inArgs, outTypes)
//     return result[0]
//   }

//   async aesDecryptBufferCbc(
//     input: Uint8Array,
//     iv: Uint8Array,
//     key: Uint8Array,
//     length: number,
//   ): Promise<Uint8Array> {
//     const inArgs = [input, iv, key, length]
//     const outTypes: OutputType[] = [RawBufferDeserializer()]
//     const result = this.callCLISync("aes_decrypt_buffer_cbc", inArgs, outTypes)
//     return result[0]
//   }

//   async eccGrumpkinMul(point: Buffer, scalar: Uint8Array): Promise<Uint8Array> {
//     const inArgs = [point, scalar]
//     const outTypes: OutputType[] = [RawBufferDeserializer()]
//     const result = this.callCLISync("ecc_grumpkin_mul", inArgs, outTypes)
//     return result[0]
//   }

//   async eccGrumpkinAdd(point1: Buffer, point2: Buffer): Promise<Uint8Array> {
//     const inArgs = [point1, point2]
//     const outTypes: OutputType[] = [RawBufferDeserializer()]
//     const result = this.callCLISync("ecc_grumpkin_add", inArgs, outTypes)
//     return result[0]
//   }

//   async eccGrumpkinBatchMul(
//     points: Buffer,
//     scalars: Uint8Array,
//     length: number,
//   ): Promise<Uint8Array> {
//     const inArgs = [points, scalars, length]
//     const outTypes: OutputType[] = [RawBufferDeserializer()]
//     const result = this.callCLISync("ecc_grumpkin_batch_mul", inArgs, outTypes)
//     return result[0]
//   }

//   async eccGrumpkinGetRandomScalarModCircuitModulus(): Promise<Uint8Array> {
//     const inArgs: any[] = []
//     const outTypes: OutputType[] = [RawBufferDeserializer()]
//     const result = this.callCLISync(
//       "ecc_grumpkin_get_random_scalar_mod_circuit_modulus",
//       inArgs,
//       outTypes,
//     )
//     return result[0]
//   }

//   async eccGrumpkinReduce512BufferModCircuitModulus(uint512Buf: Uint8Array): Promise<Uint8Array> {
//     const inArgs = [uint512Buf]
//     const outTypes: OutputType[] = [RawBufferDeserializer()]
//     const result = this.callCLISync(
//       "ecc_grumpkin_reduce_512_buffer_mod_circuit_modulus",
//       inArgs,
//       outTypes,
//     )
//     return result[0]
//   }

//   async ecdsaComputePublicKey(privateKey: Uint8Array): Promise<Uint8Array> {
//     const inArgs = [privateKey]
//     const outTypes: OutputType[] = [RawBufferDeserializer()]
//     const result = this.callCLISync("ecdsa_compute_public_key", inArgs, outTypes)
//     return result[0]
//   }

//   async ecdsaConstructSignature(msg: Uint8Array, privateKey: Uint8Array): Promise<Uint8Array> {
//     const inArgs = [msg, privateKey]
//     const outTypes: OutputType[] = [RawBufferDeserializer()]
//     const result = this.callCLISync("ecdsa_construct_signature", inArgs, outTypes)
//     return result[0]
//   }

//   async ecdsaRecoverPublicKey(
//     msg: Uint8Array,
//     sigR: Uint8Array,
//     sigS: Uint8Array,
//     sigV: Uint8Array,
//   ): Promise<Uint8Array> {
//     const inArgs = [msg, sigR, sigS, sigV]
//     const outTypes: OutputType[] = [RawBufferDeserializer()]
//     const result = this.callCLISync("ecdsa_recover_public_key", inArgs, outTypes)
//     return result[0]
//   }

//   async ecdsaVerifySignature(
//     msg: Uint8Array,
//     publicKey: Uint8Array,
//     sigR: Uint8Array,
//     sigS: Uint8Array,
//     sigV: Uint8Array,
//   ): Promise<boolean> {
//     const inArgs = [msg, publicKey, sigR, sigS, sigV]
//     const outTypes: OutputType[] = [BoolDeserializer()]
//     const result = this.callCLISync("ecdsa_verify_signature", inArgs, outTypes)
//     return result[0]
//   }

//   async schnorrComputePublicKey(privateKey: Uint8Array): Promise<Uint8Array> {
//     const inArgs = [privateKey]
//     const outTypes: OutputType[] = [RawBufferDeserializer()]
//     const result = this.callCLISync("schnorr_compute_public_key", inArgs, outTypes)
//     return result[0]
//   }

//   async schnorrConstructSignature(msg: Uint8Array, privateKey: Uint8Array): Promise<Uint8Array> {
//     const inArgs = [msg, privateKey]
//     const outTypes: OutputType[] = [RawBufferDeserializer()]
//     const result = this.callCLISync("schnorr_construct_signature", inArgs, outTypes)
//     return result[0]
//   }

//   async schnorrVerifySignature(
//     msg: Uint8Array,
//     publicKey: Uint8Array,
//     sigS: Uint8Array,
//     sigE: Uint8Array,
//   ): Promise<boolean> {
//     const inArgs = [msg, publicKey, sigS, sigE]
//     const outTypes: OutputType[] = [BoolDeserializer()]
//     const result = this.callCLISync("schnorr_verify_signature", inArgs, outTypes)
//     return result[0]
//   }

//   async eccSecp256k1Mul(point: Uint8Array, scalar: Uint8Array): Promise<Uint8Array> {
//     const inArgs = [point, scalar]
//     const outTypes: OutputType[] = [RawBufferDeserializer()]
//     const result = this.callCLISync("ecc_secp256k1_mul", inArgs, outTypes)
//     return result[0]
//   }

//   async eccSecp256k1GetRandomScalarModCircuitModulus(): Promise<Uint8Array> {
//     const inArgs: any[] = []
//     const outTypes: OutputType[] = [RawBufferDeserializer()]
//     const result = this.callCLISync(
//       "ecc_secp256k1_get_random_scalar_mod_circuit_modulus",
//       inArgs,
//       outTypes,
//     )
//     return result[0]
//   }

//   async eccSecp256k1Reduce512BufferModCircuitModulus(uint512Buf: Uint8Array): Promise<Uint8Array> {
//     const inArgs = [uint512Buf]
//     const outTypes: OutputType[] = [RawBufferDeserializer()]
//     const result = this.callCLISync(
//       "ecc_secp256k1_reduce_512_buffer_mod_circuit_modulus",
//       inArgs,
//       outTypes,
//     )
//     return result[0]
//   }

//   async srsInitSrs(
//     pointsBuf: Uint8Array,
//     numPoints: number,
//     g2PointBuf: Uint8Array,
//   ): Promise<void> {
//     const inArgs = [pointsBuf, numPoints, g2PointBuf]
//     const outTypes: OutputType[] = []
//     this.callCLISync("srs_init_srs", inArgs, outTypes)
//     return
//   }

//   async srsInitGrumpkinSrs(pointsBuf: Uint8Array, numPoints: number): Promise<void> {
//     const inArgs = [pointsBuf, numPoints]
//     const outTypes: OutputType[] = []
//     this.callCLISync("srs_init_grumpkin_srs", inArgs, outTypes)
//     return
//   }

//   async testThreads(threads: number, iterations: number): Promise<number> {
//     const inArgs = [threads, iterations]
//     const outTypes: OutputType[] = [NumberDeserializer()]
//     const result = this.callCLISync("test_threads", inArgs, outTypes)
//     return result[0]
//   }

//   async commonInitSlabAllocator(circuitSize: number): Promise<void> {
//     const inArgs = [circuitSize]
//     const outTypes: OutputType[] = []
//     this.callCLISync("common_init_slab_allocator", inArgs, outTypes)
//     return
//   }

//   acirGetCircuitSizes(
//     constraintSystemBuf: Uint8Array,
//     recursive: boolean,
//     honkRecursion: boolean,
//   ): Promise<[number, number]> {
//     const inArgs = [constraintSystemBuf, recursive, honkRecursion]
//     const outTypes: OutputType[] = [NumberDeserializer(), NumberDeserializer()]
//     const result = this.callCLISync("acir_get_circuit_sizes", inArgs, outTypes)
//     return result as any
//   }

//   async acirProveAndVerifyUltraHonk(
//     constraintSystemBuf: Uint8Array,
//     witnessBuf: Uint8Array,
//   ): Promise<boolean> {
//     const inArgs = [constraintSystemBuf, witnessBuf]
//     const outTypes: OutputType[] = [BoolDeserializer()]
//     const result = this.callCLISync("acir_prove_and_verify_ultra_honk", inArgs, outTypes)
//     return result[0]
//   }

//   async acirProveAndVerifyMegaHonk(
//     constraintSystemBuf: Uint8Array,
//     witnessBuf: Uint8Array,
//   ): Promise<boolean> {
//     const inArgs = [constraintSystemBuf, witnessBuf]
//     const outTypes: OutputType[] = [BoolDeserializer()]
//     const result = this.callCLISync("acir_prove_and_verify_mega_honk", inArgs, outTypes)
//     return result[0]
//   }

//   async acirProveAztecClient(ivcInputsBuf: Uint8Array): Promise<[Uint8Array, Uint8Array]> {
//     const inArgs = [ivcInputsBuf]
//     const outTypes: OutputType[] = [RawBufferDeserializer(), RawBufferDeserializer()]
//     const result = this.callCLISync("acir_prove_aztec_client", inArgs, outTypes)
//     return result as any
//   }

//   async acirVerifyAztecClient(proofBuf: Uint8Array, vkBuf: Uint8Array): Promise<boolean> {
//     const inArgs = [proofBuf, vkBuf]
//     const outTypes: OutputType[] = [BoolDeserializer()]
//     const result = this.callCLISync("acir_verify_aztec_client", inArgs, outTypes)
//     return result[0]
//   }

//   async acirLoadVerificationKey(acirComposerPtr: Ptr, vkBuf: Uint8Array): Promise<void> {
//     const inArgs = [acirComposerPtr, vkBuf]
//     const outTypes: OutputType[] = []
//     this.callCLISync("acir_load_verification_key", inArgs, outTypes)
//     return
//   }

//   async acirInitVerificationKey(acirComposerPtr: Ptr): Promise<void> {
//     const inArgs = [acirComposerPtr]
//     const outTypes: OutputType[] = []
//     this.callCLISync("acir_init_verification_key", inArgs, outTypes)
//     return
//   }

//   async acirGetVerificationKey(acirComposerPtr: Ptr): Promise<Uint8Array> {
//     const inArgs = [acirComposerPtr]
//     const outTypes: OutputType[] = [RawBufferDeserializer()]
//     const result = this.callCLISync("acir_get_verification_key", inArgs, outTypes)
//     return result[0]
//   }

//   async acirGetProvingKey(
//     acirComposerPtr: Ptr,
//     acirVec: Uint8Array,
//     recursive: boolean,
//   ): Promise<Uint8Array> {
//     const inArgs = [acirComposerPtr, acirVec, recursive]
//     const outTypes: OutputType[] = [RawBufferDeserializer()]
//     const result = this.callCLISync("acir_get_proving_key", inArgs, outTypes)
//     return result[0]
//   }

//   async acirVerifyProof(acirComposerPtr: Ptr, proofBuf: Uint8Array): Promise<boolean> {
//     const inArgs = [acirComposerPtr, proofBuf]
//     const outTypes: OutputType[] = [BoolDeserializer()]
//     const result = this.callCLISync("acir_verify_proof", inArgs, outTypes)
//     return result[0]
//   }

//   async acirGetSolidityVerifier(acirComposerPtr: Ptr): Promise<string> {
//     const inArgs = [acirComposerPtr]
//     const outTypes: OutputType[] = [StringDeserializer()]
//     const result = this.callCLISync("acir_get_solidity_verifier", inArgs, outTypes)
//     return result[0]
//   }

//   async acirHonkSolidityVerifier(proofBuf: Uint8Array, vkBuf: Uint8Array): Promise<string> {
//     const inArgs = [proofBuf, vkBuf]
//     const outTypes: OutputType[] = [StringDeserializer()]
//     const result = this.callCLISync("acir_honk_solidity_verifier", inArgs, outTypes)
//     return result[0]
//   }

//   async acirSerializeProofIntoFields(
//     acirComposerPtr: Ptr,
//     proofBuf: Uint8Array,
//     numInnerPublicInputs: number,
//   ): Promise<Fr[]> {
//     const inArgs = [acirComposerPtr, proofBuf, numInnerPublicInputs]
//     const outTypes: OutputType[] = [VectorDeserializer(Fr)]
//     const result = this.callCLISync("acir_serialize_proof_into_fields", inArgs, outTypes)
//     return result[0]
//   }

//   async acirSerializeVerificationKeyIntoFields(acirComposerPtr: Ptr): Promise<[Fr[], Fr]> {
//     const inArgs = [acirComposerPtr]
//     const outTypes: OutputType[] = [VectorDeserializer(Fr), Fr]
//     const result = this.callCLISync("acir_serialize_verification_key_into_fields", inArgs, outTypes)
//     return result as any
//   }

//   async acirProveUltraHonk(acirVec: Uint8Array, witnessVec: Uint8Array): Promise<Uint8Array> {
//     const inArgs = [acirVec, witnessVec]
//     const outTypes: OutputType[] = [RawBufferDeserializer()]
//     const result = this.callCLISync("acir_prove_ultra_honk", inArgs, outTypes)
//     return result[0]
//   }

//   async acirProveUltraKeccakHonk(acirVec: Uint8Array, witnessVec: Uint8Array): Promise<Uint8Array> {
//     const inArgs = [acirVec, witnessVec]
//     const outTypes: OutputType[] = [RawBufferDeserializer()]
//     const result = this.callCLISync("acir_prove_ultra_keccak_honk", inArgs, outTypes)
//     return result[0]
//   }

//   async acirProveUltraKeccakZkHonk(
//     acirVec: Uint8Array,
//     witnessVec: Uint8Array,
//   ): Promise<Uint8Array> {
//     const inArgs = [acirVec, witnessVec]
//     const outTypes: OutputType[] = [RawBufferDeserializer()]
//     const result = this.callCLISync("acir_prove_ultra_keccak_zk_honk", inArgs, outTypes)
//     return result[0]
//   }

//   async acirProveUltraStarknetHonk(
//     acirVec: Uint8Array,
//     witnessVec: Uint8Array,
//   ): Promise<Uint8Array> {
//     const inArgs = [acirVec, witnessVec]
//     const outTypes: OutputType[] = [RawBufferDeserializer()]
//     const result = this.callCLISync("acir_prove_ultra_starknet_honk", inArgs, outTypes)
//     return result[0]
//   }

//   async acirProveUltraStarknetZkHonk(
//     acirVec: Uint8Array,
//     witnessVec: Uint8Array,
//   ): Promise<Uint8Array> {
//     const inArgs = [acirVec, witnessVec]
//     const outTypes: OutputType[] = [RawBufferDeserializer()]
//     const result = this.callCLISync("acir_prove_ultra_starknet_zk_honk", inArgs, outTypes)
//     return result[0]
//   }

//   async acirVerifyUltraHonk(proofBuf: Uint8Array, vkBuf: Uint8Array): Promise<boolean> {
//     const inArgs = [proofBuf, vkBuf]
//     const outTypes: OutputType[] = [BoolDeserializer()]
//     const result = this.callCLISync("acir_verify_ultra_honk", inArgs, outTypes)
//     return result[0]
//   }

//   async acirVerifyUltraKeccakHonk(proofBuf: Uint8Array, vkBuf: Uint8Array): Promise<boolean> {
//     const inArgs = [proofBuf, vkBuf]
//     const outTypes: OutputType[] = [BoolDeserializer()]
//     const result = this.callCLISync("acir_verify_ultra_keccak_honk", inArgs, outTypes)
//     return result[0]
//   }

//   async acirVerifyUltraKeccakZkHonk(proofBuf: Uint8Array, vkBuf: Uint8Array): Promise<boolean> {
//     const inArgs = [proofBuf, vkBuf]
//     const outTypes: OutputType[] = [BoolDeserializer()]
//     const result = this.callCLISync("acir_verify_ultra_keccak_zk_honk", inArgs, outTypes)
//     return result[0]
//   }

//   async acirVerifyUltraStarknetHonk(proofBuf: Uint8Array, vkBuf: Uint8Array): Promise<boolean> {
//     const inArgs = [proofBuf, vkBuf]
//     const outTypes: OutputType[] = [BoolDeserializer()]
//     const result = this.callCLISync("acir_verify_ultra_starknet_honk", inArgs, outTypes)
//     return result[0]
//   }

//   async acirVerifyUltraStarknetZkHonk(proofBuf: Uint8Array, vkBuf: Uint8Array): Promise<boolean> {
//     const inArgs = [proofBuf, vkBuf]
//     const outTypes: OutputType[] = [BoolDeserializer()]
//     const result = this.callCLISync("acir_verify_ultra_starknet_zk_honk", inArgs, outTypes)
//     return result[0]
//   }

//   async acirWriteVkUltraHonk(acirVec: Uint8Array): Promise<Uint8Array> {
//     const inArgs = [acirVec]
//     const outTypes: OutputType[] = [RawBufferDeserializer()]
//     const result = this.callCLISync("acir_write_vk_ultra_honk", inArgs, outTypes)
//     return result[0]
//   }

//   async acirWriteVkUltraKeccakHonk(acirVec: Uint8Array): Promise<Uint8Array> {
//     const inArgs = [acirVec]
//     const outTypes: OutputType[] = [RawBufferDeserializer()]
//     const result = this.callCLISync("acir_write_vk_ultra_keccak_honk", inArgs, outTypes)
//     return result[0]
//   }

//   async acirWriteVkUltraKeccakZkHonk(acirVec: Uint8Array): Promise<Uint8Array> {
//     const inArgs = [acirVec]
//     const outTypes: OutputType[] = [RawBufferDeserializer()]
//     const result = this.callCLISync("acir_write_vk_ultra_keccak_zk_honk", inArgs, outTypes)
//     return result[0]
//   }

//   async acirWriteVkUltraStarknetHonk(acirVec: Uint8Array): Promise<Uint8Array> {
//     const inArgs = [acirVec]
//     const outTypes: OutputType[] = [RawBufferDeserializer()]
//     const result = this.callCLISync("acir_write_vk_ultra_starknet_honk", inArgs, outTypes)
//     return result[0]
//   }

//   async acirWriteVkUltraStarknetZkHonk(acirVec: Uint8Array): Promise<Uint8Array> {
//     const inArgs = [acirVec]
//     const outTypes: OutputType[] = [RawBufferDeserializer()]
//     const result = this.callCLISync("acir_write_vk_ultra_starknet_zk_honk", inArgs, outTypes)
//     return result[0]
//   }

//   async acirProofAsFieldsUltraHonk(proofBuf: Uint8Array): Promise<Fr[]> {
//     const inArgs = [proofBuf]
//     const outTypes: OutputType[] = [VectorDeserializer(Fr)]
//     const result = this.callCLISync("acir_proof_as_fields_ultra_honk", inArgs, outTypes)
//     return result[0]
//   }

//   async acirVkAsFieldsUltraHonk(vkBuf: Uint8Array): Promise<Fr[]> {
//     const inArgs = [vkBuf]
//     const outTypes: OutputType[] = [VectorDeserializer(Fr)]
//     const result = this.callCLISync("acir_vk_as_fields_ultra_honk", inArgs, outTypes)
//     return result[0]
//   }

//   async acirVkAsFieldsMegaHonk(vkBuf: Uint8Array): Promise<Fr[]> {
//     const inArgs = [vkBuf]
//     const outTypes: OutputType[] = [VectorDeserializer(Fr)]
//     const result = this.callCLISync("acir_vk_as_fields_mega_honk", inArgs, outTypes)
//     return result[0]
//   }

//   async acirGatesAztecClient(ivcInputsBuf: Uint8Array): Promise<Uint8Array> {
//     const inArgs = [ivcInputsBuf]
//     const outTypes: OutputType[] = [RawBufferDeserializer()]
//     const result = this.callCLISync("acir_gates_aztec_client", inArgs, outTypes)
//     return result[0]
//   }
// }
