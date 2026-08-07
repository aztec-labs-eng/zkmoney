/**
 * Fixture Generator for bb-rn-tester
 *
 * Runs all @aztec/bb.js WASM methods with deterministic inputs and
 * writes JSON fixtures for comparison against bb-rn.js (JSI/Rust) on mobile.
 *
 * Usage: cd scripts && npm install && npm run generate
 */

import { Barretenberg } from "@aztec/bb.js"
import {
  BN254_G1_GENERATOR,
  BN254_G2_GENERATOR,
  GRUMPKIN_G1_GENERATOR,
  SECP256K1_G1_GENERATOR,
} from "@aztec/bb.js"
import { writeFileSync, mkdirSync, readFileSync } from "fs"
import { join } from "path"

// Read the pinned @aztec/bb.js version from this script's own package.json
// at generation time. The bare version string is what each fixture records,
// which is what the CI workflow's `Verify fixture version coherence` step
// compares against (string equality, no parsing on either side).
const SCRIPTS_PKG = JSON.parse(
  readFileSync(new URL("./package.json", import.meta.url), "utf8"),
) as { dependencies?: Record<string, string> }
const BB_JS_VERSION = SCRIPTS_PKG.dependencies?.["@aztec/bb.js"]
if (!BB_JS_VERSION) {
  throw new Error(
    "Could not read dependencies['@aztec/bb.js'] from scripts/package.json",
  )
}

// ============================================================================
// Helpers
// ============================================================================

const toHex = (buf: Uint8Array): string => Buffer.from(buf).toString("hex")
const fromHex = (hex: string): Uint8Array => new Uint8Array(Buffer.from(hex, "hex"))

/** Create a 32-byte field element from a number */
function fr(n: number | bigint): Uint8Array {
  const buf = Buffer.alloc(32)
  const big = BigInt(n)
  for (let i = 31; i >= 0; i--) {
    buf[i] = Number((big >> BigInt((31 - i) * 8)) & 0xffn)
  }
  return new Uint8Array(buf)
}

/** Concat two 32-byte coords into a 64-byte point */
function pointBuf(p: { x: Uint8Array; y: Uint8Array }): string {
  return toHex(p.x) + toHex(p.y)
}

/** Concat G2 point (4 x 32 bytes = 128 bytes) */
function g2PointBuf(p: {
  x: [Uint8Array, Uint8Array]
  y: [Uint8Array, Uint8Array]
}): string {
  return toHex(p.x[0]) + toHex(p.x[1]) + toHex(p.y[0]) + toHex(p.y[1])
}

interface FixtureFile {
  category: string
  version: string
  generatedAt: string
  tests: TestVector[]
}

interface TestVector {
  name: string
  method: string
  input: Record<string, any>
  output: Record<string, any>
}

function makeFixture(category: string, tests: TestVector[]): FixtureFile {
  return {
    category,
    version: BB_JS_VERSION,
    generatedAt: new Date().toISOString(),
    tests,
  }
}

const FIXTURES_DIR = join(import.meta.dirname, "..", "fixtures")

function writeFixture(name: string, fixture: FixtureFile) {
  writeFileSync(join(FIXTURES_DIR, `${name}.json`), JSON.stringify(fixture, null, 2))
  console.log(`  wrote ${name}.json (${fixture.tests.length} tests)`)
}

// ============================================================================
// Generators
// ============================================================================

async function generatePedersen(bb: Barretenberg): Promise<void> {
  const tests: TestVector[] = []

  // pedersenHash
  for (const [name, inputs, hashIndex] of [
    ["2inputs_idx0", [fr(1), fr(2)], 0],
    ["3inputs_idx0", [fr(1), fr(2), fr(42)], 0],
    ["2inputs_idx5", [fr(100), fr(200)], 5],
  ] as const) {
    const resp = await bb.pedersenHash({
      inputs: inputs as unknown as Uint8Array[],
      hashIndex: hashIndex as number,
    })
    tests.push({
      name: `pedersenHash_${name}`,
      method: "pedersenHash",
      input: {
        inputs: (inputs as readonly Uint8Array[]).map(toHex),
        hashIndex,
      },
      output: { hash: toHex(resp.hash) },
    })
  }

  // pedersenCommit
  {
    const inputs = [fr(1), fr(2)]
    const resp = await bb.pedersenCommit({ inputs, hashIndex: 0 })
    tests.push({
      name: "pedersenCommit_2inputs_idx0",
      method: "pedersenCommit",
      input: { inputs: inputs.map(toHex), hashIndex: 0 },
      output: { point: { x: toHex(resp.point.x), y: toHex(resp.point.y) } },
    })
  }

  // pedersenHashBuffer
  {
    const input = Buffer.from("hello world bb-rn-tester")
    const resp = await bb.pedersenHashBuffer({
      input: new Uint8Array(input),
      hashIndex: 0,
    })
    tests.push({
      name: "pedersenHashBuffer_hello",
      method: "pedersenHashBuffer",
      input: { data: toHex(new Uint8Array(input)), hashIndex: 0 },
      output: { hash: toHex(resp.hash) },
    })
  }

  writeFixture("pedersen", makeFixture("pedersen", tests))
}

async function generatePoseidon2(bb: Barretenberg): Promise<void> {
  const tests: TestVector[] = []

  // poseidon2Hash
  for (const [name, inputs] of [
    ["2inputs", [fr(1), fr(2)]],
    ["4inputs", [fr(1), fr(2), fr(3), fr(4)]],
    ["1input", [fr(42)]],
  ] as const) {
    const resp = await bb.poseidon2Hash({
      inputs: inputs as unknown as Uint8Array[],
    })
    tests.push({
      name: `poseidon2Hash_${name}`,
      method: "poseidon2Hash",
      input: { inputs: (inputs as readonly Uint8Array[]).map(toHex) },
      output: { hash: toHex(resp.hash) },
    })
  }

  // poseidon2Permutation (state size 4)
  {
    const inputs = [fr(1), fr(2), fr(3), fr(4)]
    const resp = await bb.poseidon2Permutation({ inputs })
    tests.push({
      name: "poseidon2Permutation_4inputs",
      method: "poseidon2Permutation",
      input: { inputs: inputs.map(toHex) },
      output: { outputs: resp.outputs.map(toHex) },
    })
  }

  writeFixture("poseidon2", makeFixture("poseidon2", tests))
}

async function generateBlake2s(bb: Barretenberg): Promise<void> {
  const tests: TestVector[] = []

  for (const [name, data] of [
    ["empty", new Uint8Array(0)],
    ["hello", new Uint8Array(Buffer.from("hello"))],
    ["32bytes", fr(12345)],
  ] as const) {
    const hashResp = await bb.blake2s({ data: data as Uint8Array })
    tests.push({
      name: `blake2s_${name}`,
      method: "blake2s",
      input: { data: toHex(data as Uint8Array) },
      output: { hash: toHex(hashResp.hash) },
    })

    const fieldResp = await bb.blake2sToField({ data: data as Uint8Array })
    tests.push({
      name: `blake2sToField_${name}`,
      method: "blake2sToField",
      input: { data: toHex(data as Uint8Array) },
      output: { field: toHex(fieldResp.field) },
    })
  }

  writeFixture("blake2s", makeFixture("blake2s", tests))
}

async function generateAes(bb: Barretenberg): Promise<void> {
  const tests: TestVector[] = []

  // 16-byte plaintext, key, IV
  const key = new Uint8Array(16).fill(0xab)
  const iv = new Uint8Array(16).fill(0xcd)
  const plaintext = new Uint8Array(Buffer.from("0123456789abcdef"))

  const encResp = await bb.aesEncrypt({
    plaintext,
    iv,
    key,
    length: plaintext.length,
  })
  tests.push({
    name: "aes_encrypt_16bytes",
    method: "aesEncrypt",
    input: {
      plaintext: toHex(plaintext),
      iv: toHex(iv),
      key: toHex(key),
      length: plaintext.length,
    },
    output: { ciphertext: toHex(encResp.ciphertext) },
  })

  const decResp = await bb.aesDecrypt({
    ciphertext: encResp.ciphertext,
    iv,
    key,
    length: encResp.ciphertext.length,
  })
  tests.push({
    name: "aes_decrypt_roundtrip",
    method: "aesDecrypt",
    input: {
      ciphertext: toHex(encResp.ciphertext),
      iv: toHex(iv),
      key: toHex(key),
      length: encResp.ciphertext.length,
    },
    output: { plaintext: toHex(decResp.plaintext) },
  })

  writeFixture("aes", makeFixture("aes", tests))
}

async function generateGrumpkin(bb: Barretenberg): Promise<void> {
  const tests: TestVector[] = []
  const G = GRUMPKIN_G1_GENERATOR

  // grumpkinMul: G * 2
  {
    const scalar = fr(2)
    const resp = await bb.grumpkinMul({ point: G, scalar })
    tests.push({
      name: "grumpkinMul_G_times_2",
      method: "grumpkinMul",
      input: { point: { x: toHex(G.x), y: toHex(G.y) }, scalar: toHex(scalar) },
      output: { point: { x: toHex(resp.point.x), y: toHex(resp.point.y) } },
    })
  }

  // grumpkinMul: G * 42
  {
    const scalar = fr(42)
    const resp = await bb.grumpkinMul({ point: G, scalar })
    tests.push({
      name: "grumpkinMul_G_times_42",
      method: "grumpkinMul",
      input: { point: { x: toHex(G.x), y: toHex(G.y) }, scalar: toHex(scalar) },
      output: { point: { x: toHex(resp.point.x), y: toHex(resp.point.y) } },
    })
  }

  // grumpkinAdd: G*1 + G*2 (should equal G*3)
  {
    const p1Resp = await bb.grumpkinMul({ point: G, scalar: fr(1) })
    const p2Resp = await bb.grumpkinMul({ point: G, scalar: fr(2) })
    const addResp = await bb.grumpkinAdd({
      pointA: p1Resp.point,
      pointB: p2Resp.point,
    })
    tests.push({
      name: "grumpkinAdd_G1_plus_G2",
      method: "grumpkinAdd",
      input: {
        pointA: { x: toHex(p1Resp.point.x), y: toHex(p1Resp.point.y) },
        pointB: { x: toHex(p2Resp.point.x), y: toHex(p2Resp.point.y) },
      },
      output: {
        point: { x: toHex(addResp.point.x), y: toHex(addResp.point.y) },
      },
    })
  }

  // grumpkinReduce512
  {
    const input = new Uint8Array(64)
    input.fill(0xff, 0, 32)
    input.fill(0x01, 32, 64)
    const resp = await bb.grumpkinReduce512({ input })
    tests.push({
      name: "grumpkinReduce512",
      method: "grumpkinReduce512",
      input: { data: toHex(input) },
      output: { value: toHex(resp.value) },
    })
  }

  // grumpkinBatchMul
  {
    const scalar = fr(3)
    const points = [G, G]
    const resp = await bb.grumpkinBatchMul({ points, scalar })
    tests.push({
      name: "grumpkinBatchMul_2points",
      method: "grumpkinBatchMul",
      input: {
        points: points.map((p) => ({ x: toHex(p.x), y: toHex(p.y) })),
        scalar: toHex(scalar),
      },
      output: {
        points: resp.points.map((p) => ({ x: toHex(p.x), y: toHex(p.y) })),
      },
    })
  }

  writeFixture("grumpkin", makeFixture("grumpkin", tests))
}

async function generateSecp256k1(bb: Barretenberg): Promise<void> {
  const tests: TestVector[] = []
  const G = SECP256K1_G1_GENERATOR

  // secp256k1Mul: G * 7
  {
    const scalar = fr(7)
    const resp = await bb.secp256k1Mul({ point: G, scalar })
    tests.push({
      name: "secp256k1Mul_G_times_7",
      method: "secp256k1Mul",
      input: { point: { x: toHex(G.x), y: toHex(G.y) }, scalar: toHex(scalar) },
      output: { point: { x: toHex(resp.point.x), y: toHex(resp.point.y) } },
    })
  }

  // secp256k1Reduce512
  {
    const input = new Uint8Array(64)
    input.fill(0xaa, 0, 32)
    input.fill(0xbb, 32, 64)
    const resp = await bb.secp256k1Reduce512({ input })
    tests.push({
      name: "secp256k1Reduce512",
      method: "secp256k1Reduce512",
      input: { data: toHex(input) },
      output: { value: toHex(resp.value) },
    })
  }

  writeFixture("secp256k1", makeFixture("secp256k1", tests))
}

async function generateBn254(bb: Barretenberg): Promise<void> {
  const tests: TestVector[] = []
  const G1 = BN254_G1_GENERATOR
  const G2 = BN254_G2_GENERATOR

  // bn254FrSqrt
  for (const [name, input] of [
    ["of_4", fr(4)],
    ["of_9", fr(9)],
    ["of_2", fr(2)], // may not have sqrt
  ] as const) {
    const resp = await bb.bn254FrSqrt({ input: input as Uint8Array })
    tests.push({
      name: `bn254FrSqrt_${name}`,
      method: "bn254FrSqrt",
      input: { data: toHex(input as Uint8Array) },
      output: { isSquareRoot: resp.isSquareRoot, value: toHex(resp.value) },
    })
  }

  // bn254FqSqrt
  {
    const resp = await bb.bn254FqSqrt({ input: fr(4) })
    tests.push({
      name: "bn254FqSqrt_of_4",
      method: "bn254FqSqrt",
      input: { data: toHex(fr(4)) },
      output: { isSquareRoot: resp.isSquareRoot, value: toHex(resp.value) },
    })
  }

  // bn254G1Mul: G1 * 5
  {
    const scalar = fr(5)
    const resp = await bb.bn254G1Mul({ point: G1, scalar })
    tests.push({
      name: "bn254G1Mul_G_times_5",
      method: "bn254G1Mul",
      input: { point: { x: toHex(G1.x), y: toHex(G1.y) }, scalar: toHex(scalar) },
      output: { point: { x: toHex(resp.point.x), y: toHex(resp.point.y) } },
    })
  }

  // bn254G1IsOnCurve
  {
    const resp = await bb.bn254G1IsOnCurve({ point: G1 })
    tests.push({
      name: "bn254G1IsOnCurve_generator",
      method: "bn254G1IsOnCurve",
      input: { point: { x: toHex(G1.x), y: toHex(G1.y) } },
      output: { isOnCurve: resp.isOnCurve },
    })
  }

  // bn254G1IsOnCurve with bad point
  {
    const badPoint = { x: fr(1), y: fr(1) }
    const resp = await bb.bn254G1IsOnCurve({ point: badPoint })
    tests.push({
      name: "bn254G1IsOnCurve_bad_point",
      method: "bn254G1IsOnCurve",
      input: { point: { x: toHex(badPoint.x), y: toHex(badPoint.y) } },
      output: { isOnCurve: resp.isOnCurve },
    })
  }

  // bn254G2Mul: G2 * 3
  {
    const scalar = fr(3)
    const resp = await bb.bn254G2Mul({ point: G2, scalar })
    tests.push({
      name: "bn254G2Mul_G_times_3",
      method: "bn254G2Mul",
      input: {
        point: {
          x: [toHex(G2.x[0]), toHex(G2.x[1])],
          y: [toHex(G2.y[0]), toHex(G2.y[1])],
        },
        scalar: toHex(scalar),
      },
      output: {
        point: {
          x: [toHex(resp.point.x[0]), toHex(resp.point.x[1])],
          y: [toHex(resp.point.y[0]), toHex(resp.point.y[1])],
        },
      },
    })
  }

  writeFixture("bn254", makeFixture("bn254", tests))
}

async function generateSchnorr(bb: Barretenberg): Promise<void> {
  const tests: TestVector[] = []
  const privKey = fr(1) // known private key

  // schnorrComputePublicKey (deterministic)
  {
    const resp = await bb.schnorrComputePublicKey({ privateKey: privKey })
    tests.push({
      name: "schnorrComputePublicKey_key1",
      method: "schnorrComputePublicKey",
      input: { privateKey: toHex(privKey) },
      output: { publicKey: { x: toHex(resp.publicKey.x), y: toHex(resp.publicKey.y) } },
    })
  }

  // schnorrConstructSignature + verify (cross-verification)
  // v5 signs a single 32-byte field (`messageField`), not an arbitrary byte
  // message. Stored under `message` in the fixture — the on-device harness reads
  // `input.message` and passes it positionally to schnorrVerifySignature.
  {
    const messageField = fr(0x123456789abcdefn)
    const pubResp = await bb.schnorrComputePublicKey({ privateKey: privKey })
    const sigResp = await bb.schnorrConstructSignature({
      messageField,
      privateKey: privKey,
    })
    // Verify the WASM-produced signature (should be true)
    const verifyResp = await bb.schnorrVerifySignature({
      messageField,
      publicKey: pubResp.publicKey,
      s: sigResp.s,
      e: sigResp.e,
    })

    tests.push({
      name: "schnorrVerifySignature_wasm_signed",
      method: "schnorrVerifySignature",
      input: {
        message: toHex(messageField),
        publicKey: { x: toHex(pubResp.publicKey.x), y: toHex(pubResp.publicKey.y) },
        s: toHex(sigResp.s),
        e: toHex(sigResp.e),
      },
      output: { verified: verifyResp.verified },
    })
  }

  writeFixture("schnorr", makeFixture("schnorr", tests))
}

async function generateEcdsaK1(bb: Barretenberg): Promise<void> {
  const tests: TestVector[] = []
  const privKey = fr(1)

  // computePublicKey (deterministic)
  {
    const resp = await bb.ecdsaSecp256k1ComputePublicKey({ privateKey: privKey })
    tests.push({
      name: "ecdsaK1ComputePublicKey_key1",
      method: "ecdsaSecp256k1ComputePublicKey",
      input: { privateKey: toHex(privKey) },
      output: { publicKey: { x: toHex(resp.publicKey.x), y: toHex(resp.publicKey.y) } },
    })
  }

  // constructSignature + verify (cross-verification)
  {
    const message = new Uint8Array(Buffer.from("bb-rn-tester ecdsa k1 test"))
    const pubResp = await bb.ecdsaSecp256k1ComputePublicKey({ privateKey: privKey })
    const sigResp = await bb.ecdsaSecp256k1ConstructSignature({
      message,
      privateKey: privKey,
    })

    // verify
    const verifyResp = await bb.ecdsaSecp256k1VerifySignature({
      message,
      publicKey: pubResp.publicKey,
      r: sigResp.r,
      s: sigResp.s,
      v: sigResp.v,
    })
    tests.push({
      name: "ecdsaK1VerifySignature_wasm_signed",
      method: "ecdsaSecp256k1VerifySignature",
      input: {
        message: toHex(message),
        publicKey: { x: toHex(pubResp.publicKey.x), y: toHex(pubResp.publicKey.y) },
        r: toHex(sigResp.r),
        s: toHex(sigResp.s),
        v: sigResp.v,
      },
      output: { verified: verifyResp.verified },
    })

    // recoverPublicKey
    const recoverResp = await bb.ecdsaSecp256k1RecoverPublicKey({
      message,
      r: sigResp.r,
      s: sigResp.s,
      v: sigResp.v,
    })
    tests.push({
      name: "ecdsaK1RecoverPublicKey_wasm_signed",
      method: "ecdsaSecp256k1RecoverPublicKey",
      input: {
        message: toHex(message),
        r: toHex(sigResp.r),
        s: toHex(sigResp.s),
        v: sigResp.v,
      },
      output: {
        publicKey: {
          x: toHex(recoverResp.publicKey.x),
          y: toHex(recoverResp.publicKey.y),
        },
      },
    })
  }

  writeFixture("ecdsa-k1", makeFixture("ecdsa-k1", tests))
}

async function generateEcdsaR1(bb: Barretenberg): Promise<void> {
  const tests: TestVector[] = []
  const privKey = fr(1)

  // computePublicKey (deterministic)
  {
    const resp = await bb.ecdsaSecp256r1ComputePublicKey({ privateKey: privKey })
    tests.push({
      name: "ecdsaR1ComputePublicKey_key1",
      method: "ecdsaSecp256r1ComputePublicKey",
      input: { privateKey: toHex(privKey) },
      output: { publicKey: { x: toHex(resp.publicKey.x), y: toHex(resp.publicKey.y) } },
    })
  }

  // constructSignature + verify
  {
    const message = new Uint8Array(Buffer.from("bb-rn-tester ecdsa r1 test"))
    const pubResp = await bb.ecdsaSecp256r1ComputePublicKey({ privateKey: privKey })
    const sigResp = await bb.ecdsaSecp256r1ConstructSignature({
      message,
      privateKey: privKey,
    })

    const verifyResp = await bb.ecdsaSecp256r1VerifySignature({
      message,
      publicKey: pubResp.publicKey,
      r: sigResp.r,
      s: sigResp.s,
      v: sigResp.v,
    })
    tests.push({
      name: "ecdsaR1VerifySignature_wasm_signed",
      method: "ecdsaSecp256r1VerifySignature",
      input: {
        message: toHex(message),
        publicKey: { x: toHex(pubResp.publicKey.x), y: toHex(pubResp.publicKey.y) },
        r: toHex(sigResp.r),
        s: toHex(sigResp.s),
        v: sigResp.v,
      },
      output: { verified: verifyResp.verified },
    })

    // recoverPublicKey
    const recoverResp = await bb.ecdsaSecp256r1RecoverPublicKey({
      message,
      r: sigResp.r,
      s: sigResp.s,
      v: sigResp.v,
    })
    tests.push({
      name: "ecdsaR1RecoverPublicKey_wasm_signed",
      method: "ecdsaSecp256r1RecoverPublicKey",
      input: {
        message: toHex(message),
        r: toHex(sigResp.r),
        s: toHex(sigResp.s),
        v: sigResp.v,
      },
      output: {
        publicKey: {
          x: toHex(recoverResp.publicKey.x),
          y: toHex(recoverResp.publicKey.y),
        },
      },
    })
  }

  writeFixture("ecdsa-r1", makeFixture("ecdsa-r1", tests))
}

// ============================================================================
// Main
// ============================================================================

async function main() {
  console.log("Initializing Barretenberg (WASM)...")
  const bb = await Barretenberg.new()
  console.log("Barretenberg ready. Generating fixtures...\n")

  mkdirSync(FIXTURES_DIR, { recursive: true })

  await generatePedersen(bb)
  await generatePoseidon2(bb)
  await generateBlake2s(bb)
  await generateAes(bb)
  await generateGrumpkin(bb)
  await generateSecp256k1(bb)
  await generateBn254(bb)
  await generateSchnorr(bb)
  await generateEcdsaK1(bb)
  await generateEcdsaR1(bb)

  console.log("\nAll fixtures generated successfully!")
  await bb.destroy()
  process.exit(0)
}

main().catch((err) => {
  console.error("Fixture generation failed:", err)
  process.exit(1)
})
