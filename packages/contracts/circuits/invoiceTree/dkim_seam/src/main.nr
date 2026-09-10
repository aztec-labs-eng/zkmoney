//! The escrow's DKIM seam, on its own.
//!
//! `invoice_escrow::finalize` runs inside an Aztec private function, and nothing outside a sandbox
//! executes one of those. A witness builder still has to be able to check its work, so this exposes
//! the same decode and the same verifier as a circuit a test can run a witness through.
//!
//! Not shipped. `circuitSource.ts` names the three leaves and the payout circuit; this is a harness.

use invoice_escrow::dkim_seam::{DKIM_WITNESS_FIELDS, verify_dkim};

/// `bh=` decoded, then the three public values the escrow reads off a signature.
fn main(dkim: [Field; DKIM_WITNESS_FIELDS], now: u64) -> pub [Field; 35] {
    let verified = verify_dkim(dkim, now);
    let mut out: [Field; 35] = [0; 35];
    for i in 0..32 {
        out[i] = verified.body_hash[i] as Field;
    }
    out[32] = verified.payee_domain_hash;
    out[33] = verified.signer_key_hash;
    out[34] = verified.nullifier;
    out
}
