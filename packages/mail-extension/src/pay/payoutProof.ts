/**
 * Proving the payout half: this address funds a transfer to the committed account.
 *
 * `payoutAttest` verifies Bridge's RSA signature over the delivered bytes INSIDE the circuit,
 * recomputes the commitment from the intent and the account, finds it in the bytes it verified, and
 * publishes the deposit address beside it. `readBridgeWebhook` runs the same rule in TypeScript, and
 * a caller that shows one and proves the other would be offering to pay an account the circuit
 * refuses.
 *
 * The key limbs are the tree's own, from `prove/tree/dkim.ts`: one place in this package turns an
 * RSA key into the circuit's eighteen limbs, whether the key is a DKIM record's or Bridge's.
 *
 * The artifact is a PARAMETER rather than a path, which is what lets the pay page prove this: the
 * page fetches the copy the build bundled, and the end-to-end harness reads the one on disk.
 */

import { Noir } from "@aztec/noir-noir_js"
import { Barretenberg, UltraHonkBackend } from "@aztec/bb.js"

import { barrettReduction, modulusOf, toLimbs } from "../prove/tree/dkim"
import { toField } from "../prove/tree/field"
import { INTENT_ID_MAX_LEN, SIGNED_MAX_LEN, spki, type BridgePayoutWitness } from "./bridgeWebhook"
import { unpackCurrency } from "./money"

/** `PayoutClaim`'s public inputs, in proof order. The escrow reads them positionally. */
export const PAYOUT_PUBLIC_INPUTS = 10

/** The circuit's public inputs, in proof order. */
export interface PayoutProof {
  /** Poseidon2 over the modulus and Barrett parameter the signature verified under. */
  bridgeKeyHash: bigint
  ibanHash: bigint
  addressLength: number
  /** The address packed 31 bytes to a field, three fields. */
  address: string[]
  depositAddressHash: bigint
  commitment: bigint
  /** What the payee receives, off the destination Bridge signed: minor units at two places. */
  destinationMinor: bigint
  /** Its ISO-4217 code, unpacked from the field the circuit publishes. */
  destinationCurrency: string
  executeMs: number
  proveMs: number
  verifyMs: number
}

interface AbiType {
  kind: string
  length?: number
  fields?: { name: string; type: AbiType }[]
}

export interface PayoutArtifact {
  abi: { parameters: { name: string; type: AbiType }[] }
  bytecode: string
}

/** Where a minute goes. A page that says nothing for that long reads as hung. */
export type ProvingStage = "executing" | "proving" | "verifying"

export interface ProvePayoutOptions {
  /** Awaited, so a page can paint before a stage takes the main thread. */
  onStage?: (stage: ProvingStage) => Promise<void> | void
  /** bb.js defaults to 2^19 points in a browser. Pinning it shares the CRS the tree already cached. */
  srsSize?: number
  threads?: number
}

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text)

const padded = (bytes: Uint8Array, to: number): number[] =>
  Array.from({ length: to }, (_, i) => bytes[i] ?? 0)

const bytesToBigInt = (bytes: Uint8Array): bigint =>
  bytes.length === 0
    ? 0n
    : BigInt(`0x${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`)

/** The bound the artifact was compiled at. A reader mirroring another bound refuses the wrong bodies. */
function signedBound(artifact: PayoutArtifact): number | undefined {
  const webhook = artifact.abi.parameters.find((p) => p.name === "webhook")?.type
  const signed = webhook?.fields?.find((f) => f.name === "signed")?.type
  return signed?.fields?.find((f) => f.name === "storage")?.type.length
}

export async function provePayout(
  artifact: PayoutArtifact,
  witness: BridgePayoutWitness,
  options: ProvePayoutOptions = {},
): Promise<PayoutProof> {
  const bound = signedBound(artifact)
  if (bound !== SIGNED_MAX_LEN) {
    throw new Error(`circuit takes a ${bound}-byte preimage, the reader mirrors ${SIGNED_MAX_LEN}`)
  }

  const signed = utf8(witness.signed.preimage)
  if (signed.length > SIGNED_MAX_LEN)
    throw new Error(`preimage is ${signed.length} bytes, over the circuit`)
  const intent = utf8(witness.intentId)
  if (intent.length > INTENT_ID_MAX_LEN)
    throw new Error(`intent id is ${intent.length} bytes, over the circuit`)

  const modulus = await modulusOf(spki(witness.publicKeyPem), [2048])
  const inputs = {
    webhook: {
      signed: { storage: padded(signed, SIGNED_MAX_LEN), len: signed.length },
      signature: toLimbs(bytesToBigInt(witness.signed.signature)).map(toField),
      pubkey: {
        modulus: toLimbs(modulus).map(toField),
        redc: toLimbs(barrettReduction(modulus)).map(toField),
      },
    },
    intent_id: { storage: padded(intent, INTENT_ID_MAX_LEN), len: intent.length },
    iban_hash: toField(witness.publicInputs.ibanHash),
  }

  const stage = options.onStage ?? (() => {})
  const noir = new Noir(artifact as never)
  const api = await Barretenberg.new({
    ...(options.srsSize !== undefined ? { srsSize: options.srsSize } : {}),
    ...(options.threads !== undefined ? { threads: options.threads } : {}),
  })
  const backend = new UltraHonkBackend(artifact.bytecode, api)
  try {
    await stage("executing")
    const executeStart = Date.now()
    const solved = await noir.execute(inputs as never)
    const executeMs = Date.now() - executeStart

    await stage("proving")
    const proveStart = Date.now()
    const proof = await backend.generateProof(solved.witness)
    const proveMs = Date.now() - proveStart

    await stage("verifying")
    const verifyStart = Date.now()
    const ok = await backend.verifyProof(proof)
    const verifyMs = Date.now() - verifyStart
    if (!ok) throw new Error("the payout proof does not verify")

    return { ...readPublicInputs(proof.publicInputs), executeMs, proveMs, verifyMs }
  } finally {
    await api.destroy()
  }
}

/**
 * `PayoutClaim` in declaration order: key, account, address length and fields, address hash,
 * commitment, then the destination's minor units and packed currency.
 */
export function readPublicInputs(
  fields: readonly string[],
): Omit<PayoutProof, "executeMs" | "proveMs" | "verifyMs"> {
  if (fields.length !== PAYOUT_PUBLIC_INPUTS) {
    throw new Error(
      `payout proof has ${fields.length} public inputs, expected ${PAYOUT_PUBLIC_INPUTS}`,
    )
  }
  const [key, iban, length, word0, word1, word2, hash, commitment, minor, currency] = fields
  const code = unpackCurrency(BigInt(currency!))
  if (code === null) throw new Error(`payout proof publishes a currency the leaves never write`)
  return {
    bridgeKeyHash: BigInt(key!),
    ibanHash: BigInt(iban!),
    addressLength: Number(BigInt(length!)),
    address: [word0!, word1!, word2!],
    depositAddressHash: BigInt(hash!),
    commitment: BigInt(commitment!),
    destinationMinor: BigInt(minor!),
    destinationCurrency: code,
  }
}
