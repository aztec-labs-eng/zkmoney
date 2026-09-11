//! Each width verifies as itself, `EitherKey` agrees with both, and the widths name keys apart.

use crate::{
    dkim_key_hash, DkimWitness, DkimWitnessOf, DOMAIN_MAX_LEN, vectors as corpus, VerifiedDkim,
    verify_dkim,
};
use super::{EitherKey, vectors};
use zkemail::{dkim::RSAPubkey, KEY_LIMBS_2048};

fn wide<let N: u32>(limbs: [Field; N]) -> [Field; KEY_LIMBS_2048] {
    let mut out: [Field; KEY_LIMBS_2048] = [0; KEY_LIMBS_2048];
    for i in 0..N {
        out[i] = limbs[i];
    }
    out
}

fn domain<let N: u32>(text: str<N>) -> BoundedVec<u8, DOMAIN_MAX_LEN> {
    BoundedVec::from_array(text.as_bytes())
}

/// The 1024-bit vector in 2048-bit slots, as the escrow's flat witness carries it.
fn narrow_in_wide_slots() -> DkimWitnessOf<EitherKey, KEY_LIMBS_2048> {
    let w = vectors::narrow();
    DkimWitnessOf {
        header: w.header,
        signature: wide(w.signature),
        pubkey: EitherKey { modulus: wide(w.pubkey.modulus), redc: wide(w.pubkey.redc) },
        dkim_field: w.dkim_field,
        from_field: w.from_field,
        body_hash_index: w.body_hash_index,
        sdid: w.sdid,
        from_domain: w.from_domain,
        expiry: w.expiry,
    }
}

fn either(w: DkimWitness) -> DkimWitnessOf<EitherKey, KEY_LIMBS_2048> {
    DkimWitnessOf {
        header: w.header,
        signature: w.signature,
        pubkey: EitherKey { modulus: w.pubkey.modulus, redc: w.pubkey.redc },
        dkim_field: w.dkim_field,
        from_field: w.from_field,
        body_hash_index: w.body_hash_index,
        sdid: w.sdid,
        from_domain: w.from_domain,
        expiry: w.expiry,
    }
}

fn same(a: VerifiedDkim, b: VerifiedDkim) {
    assert(a.body_hash == b.body_hash, "body hash differs");
    assert(a.payee_domain_hash == b.payee_domain_hash, "payee differs");
    assert(a.signer_key_hash == b.signer_key_hash, "signer differs");
    assert(a.nullifier == b.nullifier, "nullifier differs");
}

#[test]
fn a_1024_bit_key_verifies() {
    let verified = verify_dkim(vectors::narrow(), vectors::NOW);
    assert(verified.body_hash == vectors::BODY_HASH, "body hash is not the signed bh=");
    assert(verified.signer_key_hash != 0, "signer key hash is unset");
}

#[test]
fn either_key_verifies_a_1024_bit_key_as_itself() {
    same(
        verify_dkim(narrow_in_wide_slots(), vectors::NOW),
        verify_dkim(vectors::narrow(), vectors::NOW),
    );
}

#[test]
fn either_key_verifies_a_2048_bit_key_as_itself() {
    same(
        verify_dkim(either(corpus::relaxed_relaxed()), corpus::NOW),
        verify_dkim(corpus::relaxed_relaxed(), corpus::NOW),
    );
}

/// The escrow names a 1024-bit key over its 9 limbs: not over the same limbs in 18 slots, and not
/// as any 2048-bit key under the same `d=`.
#[test]
fn widths_name_keys_apart() {
    let d = domain("nordwind.example");
    let narrow = vectors::narrow().pubkey;
    let entry = dkim_key_hash(d, narrow);

    let verified = verify_dkim(narrow_in_wide_slots(), vectors::NOW);
    assert_eq(verified.signer_key_hash, entry);

    let padded = RSAPubkey { modulus: wide(narrow.modulus), redc: wide(narrow.redc) };
    assert(entry != dkim_key_hash(d, padded), "1024-bit key named as its 18-limb padding");
    assert(entry != dkim_key_hash(d, corpus::relaxed_relaxed().pubkey), "widths share an entry");
}

#[test(should_fail_with = "1024-bit signature carries high limbs")]
fn a_1024_bit_signature_takes_no_high_limbs() {
    let mut witness = narrow_in_wide_slots();
    witness.signature[KEY_LIMBS_2048 - 1] = 1;
    let _ = verify_dkim(witness, vectors::NOW);
}

#[test(should_fail_with = "1024-bit key carries a wide Barrett parameter")]
fn a_1024_bit_key_takes_no_wide_barrett_parameter() {
    let mut witness = narrow_in_wide_slots();
    witness.pubkey.redc[KEY_LIMBS_2048 - 1] = 1;
    let _ = verify_dkim(witness, vectors::NOW);
}

/// A 2048-bit key with its high limbs dropped reads as 1024-bit, and its own Barrett parameter
/// gives it away.
#[test(should_fail_with = "1024-bit key carries a wide Barrett parameter")]
fn a_2048_bit_key_cut_to_its_low_limbs_fails() {
    let mut witness = either(corpus::relaxed_relaxed());
    for i in 9..KEY_LIMBS_2048 {
        witness.pubkey.modulus[i] = 0;
    }
    let _ = verify_dkim(witness, corpus::NOW);
}

#[test(should_fail)]
fn a_1024_bit_signature_over_another_header_fails() {
    let mut witness = narrow_in_wide_slots();
    let first = witness.header.get(0);
    witness.header.set(0, first ^ 0x20);
    let _ = verify_dkim(witness, vectors::NOW);
}
