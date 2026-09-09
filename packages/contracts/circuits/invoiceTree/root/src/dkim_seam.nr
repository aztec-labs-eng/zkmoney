//! The DKIM lane's seam.
//!
//! `zkEmail/src/dkim.nr` already does this work and measures 184,961 gates standalone. It cannot be
//! imported: it lives inside a `bin` crate, and nargo does not let one binary depend on another. So
//! the shapes are declared here and the lane closes the gap by promoting that module into a lib
//! crate both circuits depend on. Copying its logic here instead would be the wrong move twice
//! over — a second implementation to keep in step, and a divergence nothing would catch.
//!
//! The types below are `zkEmail`'s, unchanged, so the promotion is a `use` swap and not a rewrite.

use zkemail::{dkim::RSAPubkey, KEY_LIMBS_2048, Sequence};

/// Largest canonicalised signed header block. Matches `zkEmail`.
pub global HEADER_MAX_LEN: u32 = 1024;

/// Sentinel a stub compares witness data against, so the assertion fails at execution rather than
/// folding away at compile time.
global STUB_SENTINEL: Field = 0x53545542; // "STUB"

/// Everything the prover supplies about the signature. `zkEmail::dkim::DkimWitness`, unchanged.
pub struct DkimWitness {
    pub header: BoundedVec<u8, HEADER_MAX_LEN>,
    pub signature: [Field; KEY_LIMBS_2048],
    pub pubkey: RSAPubkey<KEY_LIMBS_2048>,
    pub dkim_field: Sequence,
    pub from_field: Sequence,
    pub body_hash_index: u32,
    pub sdid: Sequence,
    pub from_domain: Sequence,
    pub expiry: u64,
}

/// `zkEmail::dkim::VerifiedDkim`, unchanged.
pub struct VerifiedDkim {
    /// The `bh=` value, decoded. What the tree's finished digest must reproduce.
    pub body_hash: [u8; 32],
    pub payee_domain_hash: Field,
    pub signer_key_hash: Field,
    pub nullifier: Field,
}

/// Verify the signature, bind the signing domain to the sender, and reject an expired one.
///
/// Placeholder. The obligation is `zkEmail::dkim::verify_dkim`'s, verbatim: RSA-2048 over the
/// header, `bh=` read from the pinned DKIM-Signature field, `l=` rejected, `x=` checked against
/// `now`, and the signing domain organizationally aligned with the From domain.
pub fn verify_dkim(witness: DkimWitness, now: u64) -> VerifiedDkim {
    assert(witness.header.len() as Field != STUB_SENTINEL, "dkim verification is not implemented");
    assert(now as Field != STUB_SENTINEL, "dkim verification is not implemented");
    VerifiedDkim { body_hash: [0; 32], payee_domain_hash: 0, signer_key_hash: 0, nullifier: 0 }
}
