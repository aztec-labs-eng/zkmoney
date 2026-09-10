/**
 * Proving the payout half: this address funds a transfer to that IBAN.
 *
 * `duePayoutAttest` verifies the Ed25519 signature over the delivered bytes INSIDE the circuit and
 * reads both fields out of the bytes it verified, so the proof's `iban_hash` is a statement about
 * the account the provider signed for and not about anything a prover chose. `readDueWebhook` runs
 * the same rule in TypeScript, and a caller that shows one and proves the other would be offering
 * to pay an account the circuit refuses.
 *
 * The artifact is a PARAMETER rather than a path, which is what lets the pay page prove this: the
 * page fetches the copy the build bundled, and the end-to-end harness reads the one on disk. One
 * implementation either way, because two would be two places for a witness to be built differently.
 */

import { Noir } from "@aztec/noir-noir_js"
import { Barretenberg, UltraHonkBackend } from "@aztec/bb.js"

import { decompress, limbs, scalarOf } from "./ed25519"
import { BODY_MAX_LEN, dueKeyBytes, type DuePayoutWitness } from "./dueWebhook"

/** The circuit's public inputs, in proof order. The escrow reads them positionally. */
export interface PayoutProof {
  dueKeyHash: bigint
  ibanHash: bigint
  addressLength: number
  address: string[]
  depositAddressHash: bigint
  /** What the supplier receives, and in what. The invoice's own total is held against these. */
  amountMinor: bigint
  currency: string
  executeMs: number
  proveMs: number
  verifyMs: number
}

export interface PayoutArtifact {
  abi: { parameters: { name: string; type: unknown }[] }
  bytecode: string
}

const hexBytes = (hex: string): Uint8Array =>
  Uint8Array.from(hex.match(/.{2}/g) ?? [], (byte) => Number.parseInt(byte, 16))

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text)

export async function provePayout(
  artifact: PayoutArtifact,
  witness: DuePayoutWitness,
  pem: string,
): Promise<PayoutProof> {
  const storage = (artifact.abi.parameters[0]?.type as { fields?: { type: { length: number } }[] })
    ?.fields?.[0]?.type.length
  if (storage !== BODY_MAX_LEN) {
    throw new Error(`circuit takes a ${storage}-byte body, the reader mirrors ${BODY_MAX_LEN}`)
  }

  const body = utf8(witness.signed.rawBody)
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

    // Positional, in the order `PayoutPublicInputs` declares them: key, iban, address length, the
    // address fields, the deposit hash, then what the supplier is paid.
    const [dueKeyHash, ibanHash, addressLength, ...rest] = proof.publicInputs
    const tail = rest.slice(-3)
    const address = rest.slice(0, rest.length - 3)
    const packed = BigInt(tail[2]!)
    return {
      dueKeyHash: BigInt(dueKeyHash!),
      ibanHash: BigInt(ibanHash!),
      addressLength: Number(BigInt(addressLength!)),
      address,
      depositAddressHash: BigInt(tail[0]!),
      amountMinor: BigInt(tail[1]!),
      currency: String.fromCharCode(
        Number((packed >> 16n) & 0xffn),
        Number((packed >> 8n) & 0xffn),
        Number(packed & 0xffn),
      ),
      executeMs,
      proveMs,
      verifyMs,
    }
  } finally {
    await api.destroy()
  }
}
