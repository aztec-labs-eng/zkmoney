/** Witnesses for the two leaf circuits, and the arguments the escrow's deposit takes. */

import type { SignedPreimage } from "@obsidion/mail-core"

import { type RangeClaim, toPublicInputs } from "./claim"
import { candidateList } from "./candidates"
import { dkimWitnessFields } from "./dkim"
import { INFLATE_CLAIM_FIELDS } from "../inflate/claim"
import { PAGE_LEAF_FIELDS } from "../page/constants"
import {
  CAND_CHAIN_SEED,
  CAND_RECORD_FIELDS,
  INFLATE_BIT_START,
  LEAF_PROOF_SIZE,
  MAX_CANDIDATES,
  REF_STATE_FIELDS,
  VKEY_SIZE,
} from "./constants"
import { toField, ZERO_FIELD } from "./field"
import { NO_SENDER, type SenderPointer } from "./sender"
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
  /** The bound base64 leaf only: the attachment's chain as it stands before this chunk. */
  chain?: { stateIn: string; carryIn: { value: string; len: number } }
  /** Swept leaves only: where `@domain` is printed in the window, or none. */
  sender?: SenderPointer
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
  if (input.chunk.kind !== "base64") {
    const sender = input.sender ?? NO_SENDER
    return { witness: { ...shared, sender_at: sender.at, sender_len: sender.len } }
  }
  const witness = {
    ...shared,
    head_skip: input.chunk.headSkip ?? 0,
    decoded_offset: input.decodedOffset ?? 0,
    decoded_len: input.decodedLen ?? 0,
  }
  if (!input.chain) return { witness }
  return {
    witness,
    state_in: input.chain.stateIn,
    carry_in: { value: input.chain.carryIn.value, len: input.chain.carryIn.len },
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
/** `invoice_escrow::attachment::MAX_PAGE_ROOTS`: page roots the escrow verifies, every slot paid. */
export const MAX_PAGE_ROOTS = 4
/** The lanes' public-input widths, as `invoice_escrow::attachment` reads them. */
export { INFLATE_CLAIM_FIELDS }
export { PAGE_LEAF_FIELDS }
export const OBJECTS_CLAIM_FIELDS = 2
/** `invoice_escrow::attachment::BOUND_OBJECTS_CLAIM_FIELDS`: the objects root also publishes the file it walked, and its length. */
export const BOUND_OBJECTS_CLAIM_FIELDS = 4

/** The four attachment keys, in `invoice_claim::recursion::AttachmentKeys` order. */
export interface AttachmentKeys {
  inflate: VerificationKey
  page: VerificationKey
  objects: VerificationKey
  node: VerificationKey
}

/** One proof of one lane, as the port returned it. */
export interface LaneProof {
  publicInputs: string[]
  proofFields: string[]
}

/** One page root: a leaf's proof, or a node's over a run of leaves. */
export interface PageRootProof extends LaneProof {
  isNode: boolean
}

/** What `deposit_with_pdf_invoice` reads out of the attachment slots. */
export interface AttachmentProofs {
  /** Complete bound protocol: one inflate proof for every page. */
  streams?: LaneProof[]
  inflate: LaneProof
  /** In attachment order across every page: page 0's roots, then page 1's. */
  roots: PageRootProof[]
  objects: LaneProof
}

/** One capsule the transaction request carries: where it sits, and what it holds. */
export interface InvoiceCapsule {
  slot: number
  fields: string[]
}

/**
 * The capsules the fold calls read their leaves and keys out of.
 *
 * A fold call reads the leaves it is about to verify rather than taking them as arguments, because a
 * private function hashes its own arguments and a leaf slot is 459 fields of which 410 are the proof.
 * Nothing is given away: `verify_leaf` passes the claim as the proof's public inputs, so the
 * statement stays hashed and only the witness satisfying it moves. A wrong capsule fails the
 * verification rather than buying anything.
 *
 * Capsules rather than a live PXE hook because PXE re-executes the private functions when it proves,
 * and a hook could answer differently the second time.
 *
 * One capsule a leaf, at the leaf's index: the fold calls' widths are the set bits of the count, so
 * every slot is a leaf and none is padding.
 */
export function invoiceCapsules(
  leaves: LeafProof[],
  keys: LeafKeys,
  attachment?: AttachmentKeys,
): InvoiceCapsule[] {
  if (leaves.length === 0) throw new Error("an invoice has no leaf")

  // Seven keys wide whatever the body: the three leaf keys, then the four attachment keys, zero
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
          ? [
              ...attachment.inflate.fields,
              ...attachment.page.fields,
              ...attachment.objects.fields,
              ...attachment.node.fields,
            ]
          : [...none, ...none, ...none, ...none]),
      ],
    },
  ]
  leaves.forEach((leaf, i) => {
    out.push({
      slot: SLOT_CAPSULE_BASE + i,
      fields: [...toPublicInputs(leaf.claim), ...leaf.proofFields],
    })
  })
  return out
}

/**
 * The attachment's capsules: the inflate proof at the base, page root `i` at `base + 1 + i` led by
 * its kind, the objects proof after the last root slot. Each is the lane's public inputs then its
 * proof, which is how `hint::split` reads it back.
 */
export function attachmentCapsules(
  proofs: AttachmentProofs,
  objectsFormat: "plain" | "bound" = "plain",
): InvoiceCapsule[] {
  if (proofs.roots.length === 0) throw new Error("an attachment has no page root")
  if (proofs.roots.length > MAX_PAGE_ROOTS) {
    throw new Error(
      `an attachment carries ${proofs.roots.length} page roots; the escrow verifies ${MAX_PAGE_ROOTS}`,
    )
  }
  const capsule = (
    slot: number,
    proof: LaneProof,
    width: number,
    lane: string,
    lead: string[] = [],
  ) => {
    if (proof.publicInputs.length !== width) {
      throw new Error(`${lane} publishes ${proof.publicInputs.length} fields, not ${width}`)
    }
    if (proof.proofFields.length !== LEAF_PROOF_SIZE) {
      throw new Error(`${lane} proof is ${proof.proofFields.length} fields, not ${LEAF_PROOF_SIZE}`)
    }
    return { slot, fields: [...lead, ...proof.publicInputs, ...proof.proofFields] }
  }
  return [
    capsule(ATTACHMENT_CAPSULE_BASE, proofs.inflate, INFLATE_CLAIM_FIELDS, "inflate"),
    ...proofs.roots.map((root, i) =>
      capsule(ATTACHMENT_CAPSULE_BASE + 1 + i, root, PAGE_LEAF_FIELDS, `page root ${i}`, [
        toField(root.isNode ? 1 : 0),
      ]),
    ),
    capsule(
      ATTACHMENT_CAPSULE_BASE + 1 + MAX_PAGE_ROOTS,
      proofs.objects,
      objectsFormat === "bound" ? BOUND_OBJECTS_CLAIM_FIELDS : OBJECTS_CLAIM_FIELDS,
      "objects",
    ),
  ]
}

/** `PaylinkEmail::deposit_with_pdf_invoice`'s invoice arguments: `invoiceDepositArgs` plus the attachment's. */
export function pdfInvoiceDepositArgs(
  leaves: LeafProof[],
  keys: LeafKeys,
  attachment: AttachmentKeys,
  pageRootCount: number,
  extras: InvoiceExtras,
): InputMap {
  if (pageRootCount === 0 || pageRootCount > MAX_PAGE_ROOTS) {
    throw new Error(`the escrow verifies 1 to ${MAX_PAGE_ROOTS} page roots, not ${pageRootCount}`)
  }
  return {
    ...invoiceDepositArgs(leaves, keys, extras),
    inflate_vkey_hash: attachment.inflate.hash,
    page_vkey_hash: attachment.page.hash,
    objects_vkey_hash: attachment.objects.hash,
    node_vkey_hash: attachment.node.hash,
    page_root_count: pageRootCount,
  }
}
