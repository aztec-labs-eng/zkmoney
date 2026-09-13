/** Keep old service transports from stripping the bound PDF public inputs and attachment proofs. */
import type { StoredProof } from "../prove/queue/store"
import { toPublicInputs } from "../prove/tree/claim"
import type { InvoiceProofBody } from "./service"

export function legacyInvoiceProof(raw: string, stored: StoredProof): InvoiceProofBody {
  if (stored.boundBody || stored.format || stored.attachment) {
    throw new Error(
      "PDF proofs require the browser wallet handoff. This service route accepts text invoice proofs only.",
    )
  }
  return {
    raw,
    leaves: stored.leaves.map((leaf) => ({
      publicInputs: toPublicInputs(leaf.claim),
      proofFields: leaf.proofFields,
    })),
    keys: stored.keys,
  }
}
