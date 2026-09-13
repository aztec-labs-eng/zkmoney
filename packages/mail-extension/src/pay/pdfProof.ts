/** The pay page uses the same PDF payload checks as the wallet handoff before marking fields proved. */
import { attachmentOpen, attachmentProofs } from "../prove/attachment"
import type { StoredProof } from "../prove/queue/store"
import { pdfV2Capsules } from "../prove/tree/pdfCapsules"

export function pdfProofOpen(proof: StoredProof): string[] {
  const open: string[] = []
  if (proof.format !== "pdf-bound-v2" || !proof.boundBody)
    open.push("Regenerate the PDF proof with complete signed-body file binding")
  if (!proof.attachment) open.push("The PDF attachment proof is missing")
  else open.push(...attachmentOpen(proof.attachment))
  if (open.length) return open
  if (!proof.attachmentKeys)
    return ["The PDF verification keys are missing; prove the invoice again"]
  try {
    const attachment = attachmentProofs(proof.attachment!)
    if (!attachment) return ["The PDF attachment proof is incomplete"]
    pdfV2Capsules(proof.boundBody!, attachment, proof.attachmentKeys)
  } catch (error) {
    open.push(error instanceof Error ? error.message : String(error))
  }
  return open
}
