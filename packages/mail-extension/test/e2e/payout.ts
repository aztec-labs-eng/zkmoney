/**
 * Proving the payout half: this address funds a transfer to that IBAN.
 *
 * `duePayoutAttest` verifies the Ed25519 signature over the delivered bytes inside the circuit and
 * reads both fields out of the bytes it verified, so the proof's `iban_hash` is a statement about
 * the account DUE signed for and not about anything a prover chose. `readDueWebhook` runs the same
 * rule in TypeScript, and the harness compares the two: a disagreement means the browser would
 * offer to pay an account the circuit refuses to prove.
 */

import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { Noir } from "@aztec/noir-noir_js"
import { Barretenberg, UltraHonkBackend } from "@aztec/bb.js"

import {
  decompress,
  limbs,
  scalarOf,
} from "../../../contracts/circuits/duePayoutAttest/test/vectors/point.ts"
import { BODY_MAX_LEN, dueKeyBytes, type DuePayoutWitness } from "../../src/pay/dueWebhook"

const ARTIFACT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../contracts/circuits/duePayoutAttest/target/duePayoutAttest.json",
)

/** The circuit's public inputs, in proof order. The escrow reads them positionally. */
export interface PayoutProof {
  dueKeyHash: bigint
  ibanHash: bigint
  addressLength: number
  address: string[]
  depositAddressHash: bigint
  executeMs: number
  proveMs: number
  verifyMs: number
}

const hexBytes = (hex: string): Uint8Array =>
  Uint8Array.from(hex.match(/.{2}/g) ?? [], (byte) => Number.parseInt(byte, 16))

export async function provePayout(witness: DuePayoutWitness, pem: string): Promise<PayoutProof> {
  const artifact = JSON.parse(readFileSync(ARTIFACT, "utf8")) as {
    abi: { parameters: { name: string; type: unknown }[] }
    bytecode: string
  }
  const storage = (artifact.abi.parameters[0]?.type as { fields?: { type: { length: number } }[] })
    ?.fields?.[0]?.type.length
  if (storage !== BODY_MAX_LEN) {
    throw new Error(`circuit takes a ${storage}-byte body, the reader mirrors ${BODY_MAX_LEN}`)
  }

  const body = Buffer.from(witness.signed.rawBody, "utf8")
  if (body.length > BODY_MAX_LEN) throw new Error(`body is ${body.length} bytes, over the circuit`)
  const signature = hexBytes(witness.signed.signature)
  const pubkey = decompress(dueKeyBytes(pem))
  const point = decompress(signature.subarray(0, 32))

  const inputs = {
    body: {
      storage: Array.from({ length: BODY_MAX_LEN }, (_, i) => body[i] ?? 0),
      len: body.length,
    },
    pubkey_x: limbs(pubkey.x),
    pubkey_y: limbs(pubkey.y),
    sig_point_x: limbs(point.x),
    sig_point_y: limbs(point.y),
    sig_scalar: `0x${scalarOf(signature).toString(16)}`,
  }

  const noir = new Noir(artifact as never)
  const api = await Barretenberg.new({})
  const backend = new UltraHonkBackend(artifact.bytecode, api)
  try {
    const executeStart = Date.now()
    const solved = await noir.execute(inputs as never)
    const executeMs = Date.now() - executeStart

    const proveStart = Date.now()
    const proof = await backend.generateProof(solved.witness)
    const proveMs = Date.now() - proveStart

    const verifyStart = Date.now()
    const ok = await backend.verifyProof(proof)
    const verifyMs = Date.now() - verifyStart
    if (!ok) throw new Error("the payout proof does not verify")

    const [dueKeyHash, ibanHash, addressLength, ...rest] = proof.publicInputs
    return {
      dueKeyHash: BigInt(dueKeyHash!),
      ibanHash: BigInt(ibanHash!),
      addressLength: Number(BigInt(addressLength!)),
      address: rest.slice(0, 3),
      depositAddressHash: BigInt(rest[3]!),
      executeMs,
      proveMs,
      verifyMs,
    }
  } finally {
    await api.destroy()
  }
}
