import type { ContractBase } from "@aztec/aztec.js/contracts"
import type { Fr } from "@aztec/aztec.js/fields"
import type { AztecAddress } from "@aztec/stdlib/aztec-address"
import { paylinkTerms } from "../../src/services/paylink/paylinkNoteData.js"

/** The terms a claim on a hand-built escrow asserts, off the note its deposit wrote. */
export async function escrowTerms(escrow: ContractBase, from: AztecAddress): Promise<Fr> {
  const { result } = await escrow.methods.sync_note!().simulate({
    from,
    additionalScopes: [escrow.address],
  })
  return paylinkTerms(result)
}
