//! The DKIM lane's seam.
//!
//! `invoice_dkim::verify_dkim` does this work for real, in a lib crate `zkEmail` also depends on,
//! and its `VerifiedDkim` is the struct below. What is missing is only the decode: this seam takes a
//! FLAT field witness and nothing yet turns that into an `invoice_dkim::DkimWitness`. Pointing it at
//! the real verifier is what closes the gap, and until then `verify_dkim` below refuses everything.
//!
//! # Why the witness is flat
//!
//! An Aztec private function's arguments are Fields, hashed into one `args_hash` by the circuit
//! itself, so every argument is paid for twice — once as a witness and once in that hash. The
//! header alone is a `BoundedVec<u8, 1024>`, which is 1,025 arguments carrying one byte each.
//! Packed 31 bytes to a field it is 34, and the whole witness fits in `DKIM_WITNESS_FIELDS`.

use zkemail::KEY_LIMBS_2048;

/// Largest canonicalised signed header block. Matches `zkEmail`.
pub global HEADER_MAX_LEN: u32 = 1024;

/// Bytes per field in the packed header. 31 keeps the packing injective under BN254.
pub global HEADER_PACK_BYTES: u32 = 31;

/// Fields the packed header occupies.
pub global HEADER_FIELDS: u32 = (HEADER_MAX_LEN + HEADER_PACK_BYTES - 1) / HEADER_PACK_BYTES;

/// Where each block of the flat witness begins.
///
/// `[packed header | header length | signature | modulus | redc | dkim_field | from_field |
///   body_hash_index | sdid | from_domain | expiry]`, with each `Sequence` a `(index, length)`
/// pair. The blocks after the header are `zkEmail::dkim::DkimWitness`'s own fields in declaration
/// order, so the promotion is a decode and not a reshape.
pub global HEADER_LEN_AT: u32 = HEADER_FIELDS;
pub global SIGNATURE_AT: u32 = HEADER_LEN_AT + 1;
pub global MODULUS_AT: u32 = SIGNATURE_AT + KEY_LIMBS_2048;
pub global REDC_AT: u32 = MODULUS_AT + KEY_LIMBS_2048;
pub global DKIM_FIELD_AT: u32 = REDC_AT + KEY_LIMBS_2048;
pub global FROM_FIELD_AT: u32 = DKIM_FIELD_AT + 2;
pub global BODY_HASH_INDEX_AT: u32 = FROM_FIELD_AT + 2;
pub global SDID_AT: u32 = BODY_HASH_INDEX_AT + 1;
pub global FROM_DOMAIN_AT: u32 = SDID_AT + 2;
pub global EXPIRY_AT: u32 = FROM_DOMAIN_AT + 2;

/// Arguments the escrow spends on one signature.
pub global DKIM_WITNESS_FIELDS: u32 = EXPIRY_AT + 1;

/// Sentinel a stub compares witness data against, so the assertion fails at execution rather than
/// folding away at compile time.
global STUB_SENTINEL: Field = 0x53545542; // "STUB"

/// `zkEmail::dkim::VerifiedDkim`, unchanged.
pub struct VerifiedDkim {
    /// The `bh=` value, decoded. What the leaves' finished digest must reproduce.
    pub body_hash: [u8; 32],
    pub payee_domain_hash: Field,
    pub signer_key_hash: Field,
    pub nullifier: Field,
}

/// Verify the signature, bind the signing domain to the sender, and reject an expired one.
///
/// Placeholder. The obligation is `zkEmail::dkim::verify_dkim`'s, verbatim, over a witness decoded
/// from `flat`: RSA-2048 over the header, `bh=` read from the pinned DKIM-Signature field, `l=`
/// rejected, `x=` checked against `now`, and the signing domain organizationally aligned with the
/// From domain.
pub fn verify_dkim(flat: [Field; DKIM_WITNESS_FIELDS], now: u64) -> VerifiedDkim {
    assert(flat[HEADER_LEN_AT] != STUB_SENTINEL, "dkim verification is not implemented");
    assert(now as Field != STUB_SENTINEL, "dkim verification is not implemented");
    VerifiedDkim { body_hash: [0; 32], payee_domain_hash: 0, signer_key_hash: 0, nullifier: 0 }
}
