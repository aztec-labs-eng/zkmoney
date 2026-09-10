/**
 * The circuit's numbers, mirrored.
 *
 * Every value here also exists in `packages/contracts/circuits/invoiceTree`, and a mirror that
 * drifts is a witness the circuit rejects after minutes of proving rather than at the door. So the
 * ones the ABI can name — the window width, the reference state's width and the claim's width — are
 * re-read out of the compiled leaf by `assertArtifactAgrees` before any witness is built, and the
 * proof and key lengths are checked against what bb actually produces, in `bbPort`.
 *
 * The rest cannot be read back: `CHUNK_BYTES` only shows up as part of `LEAF_WINDOW`, and
 * `MAX_CANDIDATES` and `CAND_CHAIN_SEED` are inside the circuit's logic rather than its signature.
 * They fail as an assertion inside a proof, which is slower but still loud.
 */

/** `invoice_claim::CHUNK_BYTES` — body bytes one sweep leaf owns. */
export const CHUNK_BYTES = 5120

/** `invoice_claim::B64_CHUNK_BYTES` — body bytes one base64 leaf owns. */
export const B64_CHUNK_BYTES = 13184

/** `invoice_claim::boundary::HALO_BACK` — bytes before its own start a leaf reads. */
export const HALO_BACK = 192

/** `invoice_claim::boundary::HALO_FWD` — bytes past its own end a leaf reads. */
export const HALO_FWD = 128

/** `invoice_claim::boundary::LEAF_WINDOW`. */
export const LEAF_WINDOW = HALO_BACK + CHUNK_BYTES + HALO_FWD

/** `invoice_claim::boundary::B64_LEAF_WINDOW`. */
export const B64_LEAF_WINDOW = HALO_BACK + B64_CHUNK_BYTES + HALO_FWD

/**
 * `invoice_claim::KIND_*` — which circuit proved a leaf, and so which key verifies it.
 *
 * A claim's field 20. `deserialize` refuses anything outside the range, so these are the only three.
 */
export const KIND_INTERIOR = 0
export const KIND_FINAL = 1
export const KIND_BASE64 = 2

/** `invoice_destination::DEST_STATE_FIELDS`. */
export const DEST_STATE_FIELDS = 6

/** `invoice_claim::DEST_START` and `INFLATE_START` — where each block of a claim begins. */
export const DEST_START = 47
export const INFLATE_START = DEST_START + DEST_STATE_FIELDS

/** `invoice_claim::CLAIM_FIELDS` — a `RangeClaim` flattened. */
export const CLAIM_FIELDS = INFLATE_START + 2

/** `invoice_claim::refscan::REF_STATE_FIELDS`. */
export const REF_STATE_FIELDS = 8

/** `invoice_claim::MAX_CANDIDATES`. */
export const MAX_CANDIDATES = 32

/** `invoice_claim::candidate::CAND_RECORD_FIELDS` — one record flattened. */
export const CAND_RECORD_FIELDS = 5

/** `invoice_claim::candidate::CAND_CHAIN_SEED` — "cand". */
export const CAND_CHAIN_SEED = 0x63616e64n

/** `invoice_claim::inflate::INFLATE_BIT_START` — the bit the first chunk's walk starts at. */
export const INFLATE_BIT_START = 0

/**
 * `PaylinkEmail::INVOICE_BATCH` — leaf slots ONE fold call verifies.
 *
 * Not a ceiling on the body. `fold_invoice_leaves` calls itself for the next batch, so a long invoice
 * is folded by a line of calls inside one transaction, and what bounds the line is the transaction's
 * shared ECC op budget rather than any gate wall.
 *
 * Every slot in a batch costs a recursive verification whether the invoice fills it or not, so a
 * short last batch repeats a leaf that already proved. How many BYTES a batch reaches therefore
 * depends on what its chunks are: `CHUNK_BYTES` where a chunk is swept, and `B64_CHUNK_BYTES` where
 * it is base64.
 */
export const INVOICE_BATCH = 11

/** `invoice_claim::recursion::LEAF_PROOF_SIZE` — the `noir-recursive-no-zk` proof length. */
export const LEAF_PROOF_SIZE = 410

/** `invoice_claim::recursion::VKEY_SIZE`. */
export const VKEY_SIZE = 115

/**
 * What a leaf proves at.
 *
 * Paired with `LEAF_PROOF_SIZE`: bb rejects any other pairing outright with an ACIR proof size
 * mismatch, from inside whatever verifies the proof.
 */
export const LEAF_TARGET = "noir-recursive-no-zk" as const

/**
 * G1 points every backend initialises with.
 *
 * One number for the whole run on purpose: bb.js caches the CRS in IndexedDB under a single key and
 * only re-downloads when the cached buffer is shorter than the request, so a per-circuit size would
 * make the first small circuit download a CRS the next one throws away. 2^21 covers the largest of
 * the three leaves, the final one at 1,579,567 gates, and is a 64 MiB download, once.
 */
export const SRS_POINTS = 2 ** 21

/** Bytes the escrow can reach when every slot but the last holds a base64 leaf. */
/**
 * Leaves ONE TRANSACTION can verify, across all its fold calls.
 *
 * `INVOICE_BATCH` bounds a call; this bounds the line of them, and the two are different limits with
 * different causes. What binds here is the goblin ECC op queue, which is shared by every circuit in
 * the transaction: 3,758 usable ops at 79 an invoice-leaf verification, less the kernels' own 79 per
 * app circuit. Three batches fit and four do not.
 *
 * The ECCVM's fixed 32,768 rows could bind sooner and nobody has measured the mul fraction, so this
 * is the queue's answer rather than a proven maximum — see TOPOLOGY.md.
 */
export const MAX_INVOICE_LEAVES = INVOICE_BATCH * 3

/** Longest signed body that fits, which is every slot but the last holding base64. */
export const MAX_BODY_BYTES = (MAX_INVOICE_LEAVES - 1) * B64_CHUNK_BYTES + CHUNK_BYTES

interface AbiShape {
  parameters: { name: string; type: unknown }[]
  return_type?: { abi_type: unknown } | null
}

/** Length of an array-typed ABI node, or undefined if it is not an array. */
function arrayLength(type: unknown): number | undefined {
  const t = type as { kind?: string; length?: number }
  return t?.kind === "array" ? t.length : undefined
}

function structField(type: unknown, name: string): unknown {
  const t = type as { kind?: string; fields?: { name: string; type: unknown }[] }
  if (t?.kind !== "struct") throw new Error("ABI node is not a struct")
  const found = t.fields?.find((f) => f.name === name)
  if (!found) throw new Error(`struct has no field ${name}`)
  return found.type
}

function flatWidth(type: unknown): number {
  const t = type as { kind?: string; length?: number; type?: unknown; fields?: { type: unknown }[] }
  switch (t?.kind) {
    case "field":
    case "integer":
    case "boolean":
      return 1
    case "array":
      return (t.length ?? 0) * flatWidth(t.type)
    case "struct":
      return (t.fields ?? []).reduce((sum, f) => sum + flatWidth(f.type), 0)
    default:
      throw new Error(`unsupported ABI kind ${String(t?.kind)}`)
  }
}

function want(label: string, actual: number | undefined, expected: number) {
  if (actual !== expected)
    throw new Error(`${label}: artifact says ${actual}, mirror says ${expected}`)
}

/**
 * Check the mirrored constants against what the compiler actually emitted.
 *
 * Called once per session before any witness is built. Cheap, and it turns a silent
 * "assertion failed" thirty seconds into a proof into a named mismatch at load time.
 */
export function assertArtifactAgrees(leafAbi: unknown): void {
  const leaf = leafAbi as AbiShape
  const witness = leaf.parameters.find((p) => p.name === "witness")
  if (!witness) throw new Error("leaf ABI has no `witness` parameter")
  want("LEAF_WINDOW", arrayLength(structField(witness.type, "window")), LEAF_WINDOW)
  want("REF_STATE_FIELDS", arrayLength(structField(witness.type, "ref_state_in")), REF_STATE_FIELDS)
  want("CLAIM_FIELDS", flatWidth(leaf.return_type?.abi_type), CLAIM_FIELDS)
}

/**
 * The same for the base64 leaf, whose window is the one mirrored constant that differs.
 *
 * Worth its own check because `B64_CHUNK_BYTES` is what a witness is cut to, and a mirror one block
 * out builds windows the circuit rejects only after the hash has run.
 */
export function assertB64ArtifactAgrees(leafAbi: unknown): void {
  const leaf = leafAbi as AbiShape
  const witness = leaf.parameters.find((p) => p.name === "witness")
  if (!witness) throw new Error("base64 leaf ABI has no `witness` parameter")
  want("B64_LEAF_WINDOW", arrayLength(structField(witness.type, "window")), B64_LEAF_WINDOW)
  want("CLAIM_FIELDS", flatWidth(leaf.return_type?.abi_type), CLAIM_FIELDS)
}
