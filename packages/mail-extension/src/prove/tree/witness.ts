/** Witnesses for the two leaf circuits, and the arguments the escrow's deposit takes. */

import type { SignedPreimage } from "@obsidion/mail-core"

import { type RangeClaim, toPublicInputs } from "./claim"
import { candidateList } from "./candidates"
import { dkimWitnessFields } from "./dkim"
import {
  CAND_CHAIN_SEED,
  CAND_RECORD_FIELDS,
  INFLATE_BIT_START,
  INVOICE_BATCH,
  LEAF_PROOF_SIZE,
  MAX_CANDIDATES,
  REF_STATE_FIELDS,
  VKEY_SIZE,
} from "./constants"
import { toField, ZERO_FIELD } from "./field"
import type { LeafKeys } from "./orchestrate"
import type { InputMap, VerificationKey } from "./port"
import type { ChunkPlan, LeafPlan } from "./plan"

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
  /** Base64 only: the window of decoded bytes the leaf commits to. Zero length publishes none. */
  decodedOffset?: number
  decodedLen?: number
}

/** The base64 leaf takes three inputs the swept leaves do not; each circuit refuses the other's. */
export function leafInputMap(input: LeafInputs): InputMap {
  const shared = {
    window: Array.from(input.window),
    first_index: input.chunk.index,
    start_offset: input.chunk.start,
    byte_len: input.chunk.len,
    sha_state_in: input.shaStateIn,
    cand_chain_in: input.candChainIn,
    ref_state_in: input.refStateIn,
    inflate_bit_in: input.inflateBitIn,
  }
  if (input.chunk.kind !== "base64") return { witness: shared }
  return {
    witness: {
      ...shared,
      head_skip: input.chunk.headSkip ?? 0,
      decoded_offset: input.decodedOffset ?? 0,
      decoded_len: input.decodedLen ?? 0,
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
 * The two witnesses the escrow takes beyond the leaves, from the message they came out of.
 *
 * `preimage` is what `verifyMessage` reports for the signature that decided its verdict, and `body`
 * is the canonicalised bytes that signature's `bh=` covers — the same bytes the leaves hashed, or
 * the escrow's body-hash check fails. `whole` is the claim the leaves fold to; its `cand_chain_out`
 * is what the list is held against here rather than after a transaction has paid to find out.
 */
export async function invoiceExtras(
  preimage: SignedPreimage,
  body: Uint8Array,
  plan: LeafPlan,
  whole: RangeClaim,
  now: number,
): Promise<InvoiceExtras> {
  const list = candidateList(body, plan, whole.candChainOut, whole.candCount)
  return { now, dkim: await dkimWitnessFields(preimage), candidates: list.fields }
}

/**
 * `PaylinkEmail::deposit_with_invoice`'s invoice arguments.
 *
 * No leaves and no keys among them, only the three key hashes the registry admits and how many
 * leaves the body has. The escrow's fold calls read the leaves and the keys out of capsules
 * instead, which is what leaves a slot costing its verification and nothing else — see
 * `invoiceCapsules`.
 */
export function invoiceDepositArgs(
  leaves: LeafProof[],
  keys: LeafKeys,
  extras: InvoiceExtras,
): InputMap {
  if (leaves.length === 0) throw new Error("an invoice has no leaf")
  if (extras.candidates.length !== MAX_CANDIDATES * CAND_RECORD_FIELDS) {
    throw new Error(
      `the escrow takes ${MAX_CANDIDATES} candidate slots of ${CAND_RECORD_FIELDS} fields`,
    )
  }

  return {
    now: extras.now,
    leaf_vkey_hash: keys.leaf.hash,
    final_leaf_vkey_hash: keys.leafFinal.hash,
    base64_vkey_hash: keys.leafB64.hash,
    leaf_count: leaves.length,
    dkim: extras.dkim,
    candidates: extras.candidates,
  }
}

/** `invoice_escrow::hint`'s capsule slots. Slot 0 is never valid, so a missed capsule reads as one. */
export const KEYS_CAPSULE_SLOT = 1
export const SLOT_CAPSULE_BASE = 2
/** `invoice_escrow::hint::ATTACHMENT_CAPSULE_BASE`: the attachment's proofs, above any leaf slot. */
export const ATTACHMENT_CAPSULE_BASE = 0x10000
/** `invoice_escrow::attachment::MAX_PAGE_LEAVES`. */
export const MAX_PAGE_LEAVES = 12
/** The three lanes' public-input widths, as `invoice_escrow::attachment` reads them. */
export const INFLATE_CLAIM_FIELDS = 5
export const PAGE_LEAF_FIELDS = 77
export const OBJECTS_CLAIM_FIELDS = 2

/** The three attachment keys, in `invoice_claim::recursion::AttachmentKeys` order. */
export interface AttachmentKeys {
  inflate: VerificationKey
  page: VerificationKey
  objects: VerificationKey
}

/** One proof of one lane, as the port returned it. */
export interface LaneProof {
  publicInputs: string[]
  proofFields: string[]
}

/** What `deposit_with_pdf_invoice` reads out of the attachment slots. */
export interface AttachmentProofs {
  inflate: LaneProof
  /** In attachment order across every page: page 0's leaves, then page 1's. */
  pages: LaneProof[]
  objects: LaneProof
}

/** One capsule the transaction request carries: where it sits, and what it holds. */
export interface InvoiceCapsule {
  slot: number
  fields: string[]
}

/**
 * The capsules `fold_invoice_leaves` reads its leaves and keys out of.
 *
 * A fold call reads the batch it is about to verify rather than taking it as an argument, because a
 * private function hashes its own arguments and a leaf slot is 459 fields of which 410 are the proof.
 * Nothing is given away: `verify_leaf` passes the claim as the proof's public inputs, so the
 * statement stays hashed and only the witness satisfying it moves. A wrong capsule fails the
 * verification rather than buying anything.
 *
 * Capsules rather than a live PXE hook because PXE re-executes the private functions when it proves,
 * and a hook could answer differently the second time.
 *
 * Slots past the last leaf repeat the final one. Every slot in a batch costs a recursive verification
 * whether it is counted or not, and a leaf that already proved is the only padding that verifies.
 */
export function invoiceCapsules(
  leaves: LeafProof[],
  keys: LeafKeys,
  attachment?: AttachmentKeys,
): InvoiceCapsule[] {
  if (leaves.length === 0) throw new Error("an invoice has no leaf")

  // Six keys wide whatever the body: the three leaf keys, then the three attachment keys, zero
  // where the body has no attachment.
  const none = new Array<string>(VKEY_SIZE).fill(ZERO_FIELD)
  const out: InvoiceCapsule[] = [
    {
      slot: KEYS_CAPSULE_SLOT,
      fields: [
        ...keys.leaf.fields,
        ...keys.leafFinal.fields,
        ...keys.leafB64.fields,
        ...(attachment
          ? [...attachment.inflate.fields, ...attachment.page.fields, ...attachment.objects.fields]
          : [...none, ...none, ...none]),
      ],
    },
  ]

  const batches = Math.ceil(leaves.length / INVOICE_BATCH)
  for (let batch = 0; batch < batches; batch++) {
    for (let slot = 0; slot < INVOICE_BATCH; slot++) {
      const leaf = leaves[batch * INVOICE_BATCH + slot] ?? leaves[leaves.length - 1]
      out.push({
        slot: SLOT_CAPSULE_BASE + batch * INVOICE_BATCH + slot,
        fields: [...toPublicInputs(leaf.claim), ...leaf.proofFields],
      })
    }
  }
  return out
}

/**
 * The attachment's capsules: the inflate proof at the base, page leaf `i` at `base + 1 + i`, the
 * objects proof after the last page slot. Each is the lane's public inputs then its proof, which is
 * how `hint::split` reads it back.
 */
export function attachmentCapsules(proofs: AttachmentProofs): InvoiceCapsule[] {
  if (proofs.pages.length === 0) throw new Error("an attachment has no page leaf")
  if (proofs.pages.length > MAX_PAGE_LEAVES) {
    throw new Error(
      `an attachment carries ${proofs.pages.length} page leaves; the escrow verifies ${MAX_PAGE_LEAVES}`,
    )
  }
  const capsule = (slot: number, proof: LaneProof, width: number, lane: string) => {
    if (proof.publicInputs.length !== width) {
      throw new Error(`${lane} publishes ${proof.publicInputs.length} fields, not ${width}`)
    }
    if (proof.proofFields.length !== LEAF_PROOF_SIZE) {
      throw new Error(`${lane} proof is ${proof.proofFields.length} fields, not ${LEAF_PROOF_SIZE}`)
    }
    return { slot, fields: [...proof.publicInputs, ...proof.proofFields] }
  }
  return [
    capsule(ATTACHMENT_CAPSULE_BASE, proofs.inflate, INFLATE_CLAIM_FIELDS, "inflate"),
    ...proofs.pages.map((page, i) =>
      capsule(ATTACHMENT_CAPSULE_BASE + 1 + i, page, PAGE_LEAF_FIELDS, `page leaf ${i}`),
    ),
    capsule(
      ATTACHMENT_CAPSULE_BASE + 1 + MAX_PAGE_LEAVES,
      proofs.objects,
      OBJECTS_CLAIM_FIELDS,
      "objects",
    ),
  ]
}

/** `PaylinkEmail::deposit_with_pdf_invoice`'s invoice arguments: `invoiceDepositArgs` plus the attachment's. */
export function pdfInvoiceDepositArgs(
  leaves: LeafProof[],
  keys: LeafKeys,
  attachment: AttachmentKeys,
  pageLeafCount: number,
  extras: InvoiceExtras,
): InputMap {
  if (pageLeafCount === 0 || pageLeafCount > MAX_PAGE_LEAVES) {
    throw new Error(`the escrow verifies 1 to ${MAX_PAGE_LEAVES} page leaves, not ${pageLeafCount}`)
  }
  return {
    ...invoiceDepositArgs(leaves, keys, extras),
    inflate_vkey_hash: attachment.inflate.hash,
    page_vkey_hash: attachment.page.hash,
    objects_vkey_hash: attachment.objects.hash,
    page_leaf_count: pageLeafCount,
  }
}
