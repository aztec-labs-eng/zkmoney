/** Witnesses for the two leaf circuits, and the arguments the escrow's deposit takes. */

import { type RangeClaim, toPublicInputs } from "./claim"
import {
  CAND_CHAIN_SEED,
  CAND_RECORD_FIELDS,
  INFLATE_BIT_START,
  MAX_CANDIDATES,
  MAX_INVOICE_LEAVES,
  REF_STATE_FIELDS,
} from "./constants"
import { toField, ZERO_FIELD } from "./field"
import type { LeafKeys } from "./orchestrate"
import type { InputMap } from "./port"
import type { ChunkPlan } from "./plan"

/** What the leftmost leaf starts from. The escrow asserts each of these is where the chain began. */
export const CHAIN_START = {
  candChain: toField(CAND_CHAIN_SEED),
  refState: new Array<string>(REF_STATE_FIELDS).fill(ZERO_FIELD),
  inflateBit: INFLATE_BIT_START,
}

export interface LeafInputs {
  chunk: ChunkPlan
  window: Uint8Array
  shaStateIn: number[]
  candChainIn: string
  refStateIn: string[]
  inflateBitIn: number
}

export function leafInputMap(input: LeafInputs): InputMap {
  return {
    witness: {
      window: Array.from(input.window),
      first_index: input.chunk.index,
      start_offset: input.chunk.start,
      byte_len: input.chunk.len,
      sha_state_in: input.shaStateIn,
      cand_chain_in: input.candChainIn,
      ref_state_in: input.refStateIn,
      inflate_bit_in: input.inflateBitIn,
    },
  }
}

/** One proved leaf, as the escrow takes it: the claim it published and the proof of it. */
export interface LeafProof {
  claim: RangeClaim
  proofFields: string[]
}

/**
 * Everything the escrow needs beyond the leaves.
 *
 * Both are other lanes' work — the DKIM witness is stubbed in `invoice_escrow::dkim_seam` until
 * `zkEmail::dkim` is promoted out of its bin crate, and `candidates` is the flat list the leaves'
 * chain opens to.
 *
 * There is no payout destination here and no amount. The leaves read both out of the signed bytes
 * and the escrow's joins merged their readings, so neither is a number this side hands in.
 */
export interface InvoiceExtras {
  /** Seconds. The verifier's clock, which the DKIM key validity window is checked against. */
  now: number
  /** `DKIM_WITNESS_FIELDS` fields, `dkim_seam`'s layout. */
  dkim: string[]
  /** `MAX_CANDIDATES` records of `CAND_RECORD_FIELDS` fields, flattened. */
  candidates: string[]
}

/**
 * `PaylinkEmail::deposit_with_invoice`'s invoice arguments.
 *
 * Slots past the leaf count repeat the last leaf. Every slot costs a recursive verification whether
 * it is counted or not, and repeating a leaf that already proved is the only padding that verifies.
 */
export function invoiceDepositArgs(
  leaves: LeafProof[],
  keys: LeafKeys,
  extras: InvoiceExtras,
): InputMap {
  if (leaves.length === 0) throw new Error("an invoice has no leaf")
  if (leaves.length > MAX_INVOICE_LEAVES) {
    throw new Error(`${leaves.length} leaves; the escrow verifies ${MAX_INVOICE_LEAVES}`)
  }
  if (extras.candidates.length !== MAX_CANDIDATES * CAND_RECORD_FIELDS) {
    throw new Error(
      `the escrow takes ${MAX_CANDIDATES} candidate slots of ${CAND_RECORD_FIELDS} fields`,
    )
  }

  const padding = leaves[leaves.length - 1]
  const slots = Array.from({ length: MAX_INVOICE_LEAVES }, (_, i) => leaves[i] ?? padding)

  return {
    now: extras.now,
    leaf_vkey: keys.leaf.fields,
    leaf_vkey_hash: keys.leaf.hash,
    final_leaf_vkey: keys.leafFinal.fields,
    final_leaf_vkey_hash: keys.leafFinal.hash,
    base64_vkey: keys.leafB64.fields,
    base64_vkey_hash: keys.leafB64.hash,
    leaf_claims: slots.map((slot) => toPublicInputs(slot.claim)),
    leaf_proofs: slots.map((slot) => slot.proofFields),
    leaf_count: leaves.length,
    dkim: extras.dkim,
    candidates: extras.candidates,
  }
}
