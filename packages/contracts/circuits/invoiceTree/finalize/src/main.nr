//! `invoice_escrow::finalize`, on its own.
//!
//! Everything `PaylinkEmail::deposit_with_invoice` decides ABOUT AN INVOICE happens in one pure
//! function of a folded claim, a DKIM witness and a candidate list. The private function around it
//! adds the leaf verifications, the note and the token pull, none of which a witness builder can
//! check. So this is what a witness builder runs its work through: the signature, the body hash, the
//! chain, the score and the payout destination, all under the escrow's own assertions.
//!
//! Not shipped. `circuitSource.ts` names the three leaves and the payout circuit; this is a harness.

use invoice_claim::{CLAIM_FIELDS, deserialize};
use invoice_escrow::{CANDIDATE_LIST_FIELDS, dkim_seam::DKIM_WITNESS_FIELDS, finalize};

/// `InvoiceClaim`'s fields in declaration order.
fn main(
    body: [Field; CLAIM_FIELDS],
    dkim: [Field; DKIM_WITNESS_FIELDS],
    candidates: [Field; CANDIDATE_LIST_FIELDS],
    now: u64,
) -> pub [Field; 7] {
    let claim = finalize(deserialize(body), dkim, candidates, now);
    [
        claim.payee_domain_hash,
        claim.amount,
        claim.currency,
        claim.reference,
        claim.nullifier,
        claim.signer_key_hash,
        claim.iban_hash,
    ]
}
