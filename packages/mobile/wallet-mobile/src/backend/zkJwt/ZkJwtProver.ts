/**
 * zkJWT proof generation on-device via bb-rn.js (native Rust JSI).
 *
 * Two entry points:
 *   - proveFromJwt()  — production: accepts prepared JwtInput + caller, returns
 *                        proof/vkey/publicInputs as hex strings ready for claim_zk
 *   - proveZkJwtFixture() — diagnostic: uses bundled test inputs, writes fixtures
 *                        to documents dir + clipboard for SDK tests
 */

import * as Clipboard from "expo-clipboard"
import RNFS from "react-native-fs"
import { Fr } from "@aztec/foundation/curves/bn254"
import {
  setupCircuit,
  generateProof,
  clearCircuit,
  type ProofResult,
} from "../../../modules/noir-prover"
import { getZkJwtCircuitManifest } from "./zkJwtCircuit"
import type { JwtInput } from "@obsidion/sdk"

export interface ZkJwtProofResult {
  proof: string[]
  vkey: string[]
  publicInputs: string[]
}

export interface ZkJwtFixtureResult {
  proofHex: string[]
  publicInputsHex: string[]
  vkBase64: string
  outputDir: string
  clipboardChars: number
}

function vkBytesToFields(vkBytes: Uint8Array): Fr[] {
  const fields: Fr[] = []
  for (let i = 0; i < 115; i++) {
    fields.push(Fr.fromBuffer(Buffer.from(vkBytes.subarray(i * 32, (i + 1) * 32))))
  }
  return fields
}

function frToHex(f: Fr): string {
  return "0x" + f.toBuffer().toString("hex")
}

function bytesToBase64(bytes: Uint8Array): string {
  let s = ""
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]!)
  // @ts-ignore — btoa is available in RN
  return typeof btoa === "function" ? btoa(s) : Buffer.from(bytes).toString("base64")
}

/**
 * Generate a zkJWT proof from a real JWT + caller address.
 * Returns hex-encoded proof/vkey/publicInputs ready for PaylinkEmailZkClaimService.
 */
export async function proveFromJwt(jwtInput: JwtInput, caller: string): Promise<ZkJwtProofResult> {
  const manifest = getZkJwtCircuitManifest()
  // Convert bigint nonce_preimage to hex string — msgpack can't encode large bigints
  const serializedJwt = {
    ...jwtInput,
    nonce_preimage:
      typeof jwtInput.nonce_preimage === "bigint"
        ? "0x" + jwtInput.nonce_preimage.toString(16).padStart(64, "0")
        : String(jwtInput.nonce_preimage),
  }
  const inputs = { jwt: serializedJwt, caller }

  console.log("[ZkJwtProver] proveFromJwt — setupCircuit")
  const circuitId = await setupCircuit(manifest)

  try {
    console.log("[ZkJwtProver] generateProof")
    const result: ProofResult = await generateProof(inputs, circuitId, "")

    const proof = result.proof.map(frToHex)
    const vkey = vkBytesToFields(result.vkBytes).map(frToHex)
    const publicInputs = result.publicInputs.map(frToHex)

    console.log(
      `[ZkJwtProver] proof=${proof.length} vkey=${vkey.length} pubInputs=${publicInputs.length}`,
    )
    return { proof, vkey, publicInputs }
  } finally {
    await clearCircuit(circuitId)
  }
}
