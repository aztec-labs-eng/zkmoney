/** The dedicated pdf-bound-v3 escrow ABI. Legacy body/attachment capsules cannot enter this lane. */
import { fileFlush } from "../objects/state"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { BOUND_FIELDS, boundFields, readBoundClaim, sameFields, type BoundBodyProof } from "./bound"
import { LEAF_PROOF_SIZE, VKEY_SIZE } from "./constants"
import { toField } from "./field"
import { PAGE_LEAF_FIELDS } from "../page/constants"
import type { AttachmentKeys, AttachmentProofs, InvoiceCapsule, LaneProof } from "./witness"
import { INFLATE_CLAIM_FIELDS, MAX_PAGE_ROOTS } from "./witness"

export const PDF_V3_KEYS_SLOT = 0x30000
export const PDF_V3_BODY_SLOT = 0x30001
export const PDF_V3_STREAM_BASE = 0x30010
export const PDF_V3_PAGE_BASE = 0x30020
export const PDF_V3_OBJECTS_SLOT = 0x30030

export function pdfV3Capsules(
  body: BoundBodyProof,
  attachment: AttachmentProofs,
  keys: AttachmentKeys,
): InvoiceCapsule[] {
  if (body.keys.length !== 4) throw new Error("the bound body requires four admitted keys")
  const root = body.root
  const claim = readBoundClaim(root.publicInputs)
  if (!sameFields(root.publicInputs, boundFields(root.claim)))
    throw new Error("bound body metadata disagrees with its public inputs")
  if (body.leafCount !== claim.range.chunkCount || root.isNode !== body.leafCount > 1)
    throw new Error("bound body root has an inconsistent leaf count or kind")
  const allKeys = [...body.keys, keys.inflate, keys.page, keys.objects, keys.node]
  for (const key of allKeys) {
    if (key.fields.length !== VKEY_SIZE) throw new Error("PDF verification key has the wrong width")
    if (poseidon2Hash(key.fields.map(BigInt)) !== BigInt(key.hash))
      throw new Error("PDF verification key hash does not bind its fields")
  }
  if (
    !sameFields(
      body.keys.map((key) => key.hash),
      claim.keyHashes,
    )
  )
    throw new Error("bound root names another key set")
  if (
    attachment.objects.publicInputs.length !== 4 ||
    BigInt(attachment.objects.publicInputs[2]!) !==
      fileFlush(BigInt(claim.stateOut), {
        value: BigInt(claim.carryOut.value),
        len: claim.carryOut.len,
      }) ||
    BigInt(attachment.objects.publicInputs[3]!) !== BigInt(claim.countOut)
  )
    throw new Error("the objects proof does not bind the signed PDF file")
  const count = attachment.roots.length
  if (count === 0 || count > MAX_PAGE_ROOTS)
    throw new Error(`the bound PDF requires one to ${MAX_PAGE_ROOTS} page roots`)
  if (attachment.streams?.length !== count)
    throw new Error("the bound PDF needs one authenticated stream for every page")
  const capsule = (
    slot: number,
    proof: LaneProof,
    width: number,
    lead: string[] = [],
  ): InvoiceCapsule => {
    if (proof.publicInputs.length !== width || proof.proofFields.length !== LEAF_PROOF_SIZE)
      throw new Error("PDF proof does not match its lane's ABI")
    return { slot, fields: [...lead, ...proof.publicInputs, ...proof.proofFields] }
  }
  return [
    { slot: PDF_V3_KEYS_SLOT, fields: allKeys.flatMap((key) => key.fields) },
    capsule(PDF_V3_BODY_SLOT, root, BOUND_FIELDS, [toField(root.isNode ? 3 : claim.range.kind)]),
    ...attachment.streams.map((stream, i) =>
      capsule(PDF_V3_STREAM_BASE + i, stream, INFLATE_CLAIM_FIELDS),
    ),
    ...attachment.roots.map((page, i) =>
      capsule(PDF_V3_PAGE_BASE + i, page, PAGE_LEAF_FIELDS, [toField(page.isNode ? 1 : 0)]),
    ),
    capsule(PDF_V3_OBJECTS_SLOT, attachment.objects, 4),
  ]
}
