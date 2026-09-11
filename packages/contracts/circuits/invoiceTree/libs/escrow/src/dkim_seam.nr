//! The escrow's DKIM witness, and the decode into the one verifier.
//!
//! `zkEmail/src/dkim.nr` already does this work and measures 184,961 gates standalone. It cannot be
//! imported: it lives inside a `bin` crate, and nargo does not let one binary depend on another. So
//! the shape is declared here and the lane closes the gap by promoting that module into a lib crate
//! both circuits depend on.
//!
//! # Why the witness is flat
//!
//! An Aztec private function's arguments are Fields, hashed into one `args_hash` by the circuit
//! itself, so every argument is paid for twice — once as a witness and once in that hash. The
//! header alone is a `BoundedVec<u8, 1024>`, which is 1,025 arguments carrying one byte each.
//! Packed 31 bytes to a field it is 34, and the whole witness fits in `DKIM_WITNESS_FIELDS`.

use invoice_dkim::{DkimWitnessOf, key::EitherKey, verify_dkim as verify_signature};
use zkemail::{KEY_LIMBS_2048, Sequence};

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

/// `invoice_dkim::VerifiedDkim`, re-exported so consumers need not name two crates.
pub use invoice_dkim::VerifiedDkim;

/// Verify the signature, bind the signing domain to the sender, and reject an expired one.
///
/// RSA over the header at the key's own width, `bh=` read from the pinned DKIM-Signature field,
/// `l=` rejected, `x=` checked against `now`, and the signing domain organizationally aligned with
/// the From domain — all of it `invoice_dkim`'s, over the witness decoded here.
pub fn verify_dkim(flat: [Field; DKIM_WITNESS_FIELDS], now: u64) -> VerifiedDkim {
    verify_signature(decode(flat), now)
}

/// The flat witness as `invoice_dkim` takes it.
///
/// Every pointer is read as a `u32` without a range check, and every byte of the header without one
/// either. Neither needs one: `verify_dkim` re-hashes the header it is handed and every other field
/// indexes into it, so a pointer that does not land where it claims fails there. The one cast that
/// does carry a check is the header's own bytes — `to_be_bytes` refuses a field too large to be 31
/// of them, which is what keeps the packing injective and stops one field standing for two headers.
fn decode(flat: [Field; DKIM_WITNESS_FIELDS]) -> DkimWitnessOf<EitherKey, KEY_LIMBS_2048> {
    DkimWitnessOf {
        header: header(flat, flat[HEADER_LEN_AT] as u32),
        signature: limbs(flat, SIGNATURE_AT),
        pubkey: EitherKey { modulus: limbs(flat, MODULUS_AT), redc: limbs(flat, REDC_AT) },
        dkim_field: sequence(flat, DKIM_FIELD_AT),
        from_field: sequence(flat, FROM_FIELD_AT),
        body_hash_index: flat[BODY_HASH_INDEX_AT] as u32,
        sdid: sequence(flat, SDID_AT),
        from_domain: sequence(flat, FROM_DOMAIN_AT),
        expiry: flat[EXPIRY_AT] as u64,
    }
}

/// The header, unpacked 31 bytes to a field, big-endian.
///
/// `HEADER_FIELDS * HEADER_PACK_BYTES` overruns `HEADER_MAX_LEN` by the last field's tail, which is
/// dropped: the packer leaves it zero and nothing reads past `len`.
fn header(flat: [Field; DKIM_WITNESS_FIELDS], len: u32) -> BoundedVec<u8, HEADER_MAX_LEN> {
    assert(len <= HEADER_MAX_LEN, "signed header is longer than the escrow verifies");

    let mut bytes: [u8; HEADER_MAX_LEN] = [0; HEADER_MAX_LEN];
    for f in 0..HEADER_FIELDS {
        let chunk: [u8; HEADER_PACK_BYTES] = flat[f].to_be_bytes();
        for k in 0..HEADER_PACK_BYTES {
            let at = f * HEADER_PACK_BYTES + k;
            if at < HEADER_MAX_LEN {
                bytes[at] = chunk[k];
            }
        }
    }
    BoundedVec::from_parts(bytes, len)
}

fn limbs(flat: [Field; DKIM_WITNESS_FIELDS], at: u32) -> [Field; KEY_LIMBS_2048] {
    let mut out: [Field; KEY_LIMBS_2048] = [0; KEY_LIMBS_2048];
    for i in 0..KEY_LIMBS_2048 {
        out[i] = flat[at + i];
    }
    out
}

/// An `(index, length)` pair, in the order the layout above lists them.
fn sequence(flat: [Field; DKIM_WITNESS_FIELDS], at: u32) -> Sequence {
    Sequence { index: flat[at] as u32, length: flat[at + 1] as u32 }
}
