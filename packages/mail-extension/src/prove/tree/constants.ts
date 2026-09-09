/**
 * The circuit's numbers, mirrored.
 *
 * Every value here also exists in `packages/contracts/circuits/invoiceTree`, and a mirror that
 * drifts is a witness the circuit rejects after minutes of proving rather than at the door. So the
 * ones the ABI can name — the window width, the reference state's width, the claim's width, and the
 * proof and key lengths a parent takes — are re-read out of the compiled artifact by
 * `assertArtifactAgrees` before any witness is built.
 *
 * The rest cannot be read back: `CHUNK_BYTES` only shows up as part of `LEAF_WINDOW`, and
 * `MAX_CANDIDATES` and `CAND_CHAIN_SEED` are inside the circuit's logic rather than its signature.
 * They fail as an assertion inside a proof, which is slower but still loud.
 */

/** `invoice_claim::CHUNK_BYTES` — body bytes one leaf owns. */
export const CHUNK_BYTES = 4096

/** `invoice_claim::boundary::HALO_BACK` — bytes before its own start a leaf reads. */
export const HALO_BACK = 192

/** `invoice_claim::boundary::HALO_FWD` — bytes past its own end a leaf reads. */
export const HALO_FWD = 128

/** `invoice_claim::boundary::LEAF_WINDOW`. */
export const LEAF_WINDOW = HALO_BACK + CHUNK_BYTES + HALO_FWD

/** `invoice_destination::DEST_STATE_FIELDS`. */
export const DEST_STATE_FIELDS = 6

/** `invoice_claim::DEST_START` and `INFLATE_START` — where each block of a claim begins. */
export const DEST_START = 50
export const INFLATE_START = DEST_START + DEST_STATE_FIELDS

/** `invoice_claim::CLAIM_FIELDS` — a `RangeClaim` flattened. */
export const CLAIM_FIELDS = INFLATE_START + 2

/** `invoice_claim::refscan::REF_STATE_FIELDS`. */
export const REF_STATE_FIELDS = 8

/** `invoice_claim::MAX_CANDIDATES`. */
export const MAX_CANDIDATES = 32

/** `invoice_claim::candidate::CAND_CHAIN_SEED` — "cand". */
export const CAND_CHAIN_SEED = 0x63616e64n

/** `invoice_claim::inflate::INFLATE_BIT_START` — the bit the first chunk's walk starts at. */
export const INFLATE_BIT_START = 0

/**
 * The three key hashes `invoice_root` compiles in as the set it admits.
 *
 * The one mirror here that is not a number the ABI can report: it is a hash OF the compiled leaf,
 * final-leaf and node circuits, so recompiling any of them moves it and the root then refuses every
 * tree the recompiled circuits can build. `test/tree/vk.node.test.ts` compares these against what
 * bb derives from the artifacts on this machine, which is what turns that into a named mismatch.
 *
 * The values live in `root/src/main.nr` as `LEAF_VK_HASH`, `FINAL_LEAF_VK_HASH` and `NODE_VK_HASH`.
 */
export const ROOT_ADMITS = {
  leaf: "0x0ca6f097cdba1d11176a327cf519620a15c53154093c8b89cb90a0c5aa733623",
  leafFinal: "0x134a01a034e58b2fbeed997bf74f25309e9d4f01397695a525b788b29f8656ba",
  node: "0x1483cc6dd2de0f3c6577253cd65ef8b461e936b64f15c197f22723acb640d57a",
} as const

/** `invoice_claim::recursion::CHILD_PROOF_SIZE` — the `noir-recursive-no-zk` proof length. */
export const CHILD_PROOF_SIZE = 410

/** `invoice_claim::recursion::VKEY_SIZE`. */
export const VKEY_SIZE = 115

/**
 * Children prove at the cheap target; only the root's outward-facing proof needs zk. Paired with
 * `CHILD_PROOF_SIZE`: bb rejects any other pairing outright with an ACIR proof size mismatch.
 */
export const CHILD_TARGET = "noir-recursive-no-zk" as const

/** What the root's proof goes to chain as, and what `paylink_email`'s `PROOF_SIZE` pins. */
export const ROOT_TARGET = "noir-recursive" as const

/**
 * G1 points every backend in the tree initialises with.
 *
 * One number for the whole run on purpose: bb.js caches the CRS in IndexedDB under a single key and
 * only re-downloads when the cached buffer is shorter than the request, so a per-circuit size would
 * make the first small circuit download a CRS the next one throws away. 2^21 covers the largest
 * circuit here — the aggregation node at 1,429,541 gates — and is a 64 MiB download, once.
 */
export const SRS_POINTS = 2 ** 21

/** Chunks a body of this length splits into. */
export function chunkCount(bodyLen: number): number {
  if (bodyLen <= 0) throw new Error("body is empty")
  return Math.ceil(bodyLen / CHUNK_BYTES)
}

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
export function assertArtifactAgrees(leafAbi: unknown, nodeAbi: unknown): void {
  const leaf = leafAbi as AbiShape
  const witness = leaf.parameters.find((p) => p.name === "witness")
  if (!witness) throw new Error("leaf ABI has no `witness` parameter")
  want("LEAF_WINDOW", arrayLength(structField(witness.type, "window")), LEAF_WINDOW)
  want("REF_STATE_FIELDS", arrayLength(structField(witness.type, "ref_state_in")), REF_STATE_FIELDS)
  want("CLAIM_FIELDS", flatWidth(leaf.return_type?.abi_type), CLAIM_FIELDS)

  const node = nodeAbi as AbiShape
  const proof = node.parameters.find((p) => p.name === "left_proof")
  if (!proof) throw new Error("node ABI has no `left_proof` parameter")
  want("CHILD_PROOF_SIZE", arrayLength(structField(proof.type, "proof")), CHILD_PROOF_SIZE)
  want("VKEY_SIZE", arrayLength(structField(proof.type, "vkey")), VKEY_SIZE)
  want("CLAIM_FIELDS (node)", flatWidth(node.return_type?.abi_type), CLAIM_FIELDS)
}
