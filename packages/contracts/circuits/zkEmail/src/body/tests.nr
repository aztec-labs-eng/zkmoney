//! Fixtures are the canonicalised bodies and `bh=` values from `test/vectors/out/*.json`, which the
//! generator stamps with the reference verifier's own verdict. Bodies and body hashes do not depend
//! on the signing key, so regenerating the corpus leaves them byte-identical.

use crate::body::{assert_prefix_holds_no_candidates, BodyWitness, seal, SHA256_IV, verify_body};
use crate::SIGNED_MAX_LEN;
use zkemail::partial_hash::{partial_sha256_var_end, partial_sha256_var_start};

/// UTF-8 and latin1 agree on the ASCII the corpus uses; the oracle reads latin1, so '£' is one byte.
global POUND: u8 = 0xA3;

/// ISO-4217 "GBP" packed big-endian, the form `scan_candidate` takes a currency in.
global GBP: Field = 0x474250;

/// Block-aligned split used to demonstrate the hidden-figure hazard on `INVOICE_BODY`.
global SPLIT: u32 = 512;

fn padded<let N: u32>(src: [u8; N]) -> [u8; SIGNED_MAX_LEN] {
    let mut storage: [u8; SIGNED_MAX_LEN] = [0; SIGNED_MAX_LEN];
    for i in 0..N {
        storage[i] = src[i];
    }
    storage
}

fn no_prefix(storage: [u8; SIGNED_MAX_LEN], len: u32) -> BodyWitness {
    BodyWitness {
        prefix_state: SHA256_IV,
        prefix_blocks: 0,
        tail: BoundedVec::from_parts(storage, len),
    }
}

fn whole<let N: u32>(src: [u8; N]) -> BodyWitness {
    no_prefix(padded(src), N)
}

#[test]
fn accepts_the_signed_body() {
    let scanned = verify_body(whole(RELAXED_BODY), RELAXED_BH);
    assert_eq(scanned.len(), RELAXED_BODY.len());
}

/// Nothing here canonicalises: the same message under `c=relaxed/simple` is a different byte string
/// with a different `bh=`, and both verify because the prover supplies the bytes the signer hashed.
#[test]
fn accepts_simple_canonicalisation() {
    let scanned = verify_body(whole(SIMPLE_BODY), SIMPLE_BH);
    assert_eq(scanned.len(), SIMPLE_BODY.len());
}

#[test]
fn accepts_a_body_shorter_than_one_block() {
    let _ = verify_body(whole(SHORT_BODY), SHORT_BH);
}

#[test]
fn accepts_a_multi_block_body() {
    let scanned = verify_body(whole(INVOICE_BODY), INVOICE_BH);
    assert_eq(scanned.len(), 972);
}

/// Cross-check against the maintained `sha256` crate at the tail lengths that change which padding
/// branch runs. 56 and 57 straddle the edge where the length field no longer fits and the padding
/// takes a block of its own; 64 is the full-block reset; 0 is a body DKIM allows. The corpus bodies
/// are 19, 47, 50 and 972 bytes, so none of them reach that edge.
fn agrees_with_sha256_var<let K: u32>(lengths: [u32; K]) {
    for k in 0..K {
        let len = lengths[k];
        let mut storage: [u8; SIGNED_MAX_LEN] = [0; SIGNED_MAX_LEN];
        for i in 0..SIGNED_MAX_LEN {
            if i < len {
                storage[i] = ((i * 31 + 7) % 251) as u8;
            }
        }
        let scanned = verify_body(
            no_prefix(storage, len),
            sha256::sha256_var(storage, len as u64),
        );
        assert_eq(scanned.len(), len);
    }
}

#[test]
fn agrees_with_sha256_var_at_the_padding_edges() {
    agrees_with_sha256_var([0, 56, 57, 64]);
}

/// A tail filling the window, against a digest from Python's hashlib rather than a second SHA in
/// circuit: one hash instead of two, and an independent implementation. `WINDOW_PATTERN_BH` is
/// sha256 of `((i * 31 + 7) % 251)` over `0..8192`, so it pins `SIGNED_MAX_LEN` too.
#[test]
fn hashes_a_tail_that_fills_the_window() {
    let mut storage: [u8; SIGNED_MAX_LEN] = [0; SIGNED_MAX_LEN];
    for i in 0..SIGNED_MAX_LEN {
        storage[i] = ((i * 31 + 7) % 251) as u8;
    }
    let scanned = verify_body(no_prefix(storage, SIGNED_MAX_LEN), WINDOW_PATTERN_BH);
    assert_eq(scanned.len(), SIGNED_MAX_LEN);
}

global WINDOW_PATTERN_BH: [u8; 32] = [
    76, 82, 63, 206, 76, 159, 128, 231, 152, 61, 230, 112, 193, 4, 166, 33, 112, 25, 135, 134, 28,
    239, 250, 98, 56, 236, 166, 86, 61, 38, 219, 22,
];

#[test(should_fail_with = "body hash does not match bh=")]
fn rejects_a_flipped_byte() {
    let mut storage = padded(INVOICE_BODY);
    storage[900] = storage[900] ^ 1;
    let _ = verify_body(no_prefix(storage, INVOICE_BODY.len()), INVOICE_BH);
}

#[test(should_fail_with = "body hash does not match bh=")]
fn rejects_a_truncated_tail() {
    let _ = verify_body(
        no_prefix(padded(INVOICE_BODY), INVOICE_BODY.len() - 1),
        INVOICE_BH,
    );
}

#[test(should_fail_with = "body hash does not match bh=")]
fn rejects_an_appended_byte() {
    let mut storage = padded(INVOICE_BODY);
    storage[INVOICE_BODY.len()] = 0x30;
    let _ = verify_body(no_prefix(storage, INVOICE_BODY.len() + 1), INVOICE_BH);
}

#[test(should_fail_with = "body hash does not match bh=")]
fn rejects_another_bodys_hash() {
    let _ = verify_body(whole(INVOICE_BODY), RELAXED_BH);
}

/// The digest is blind to where the split falls: a prover who pre-hashes the first `SPLIT` bytes
/// reaches the signed `bh=` with six of the nine currency figures outside the scan window. Only the
/// prefix obligation stops it, which is why that obligation is not decoration.
#[test]
fn moving_the_split_point_keeps_the_digest() {
    let mut prefix: [u8; SPLIT] = [0; SPLIT];
    for i in 0..SPLIT {
        prefix[i] = INVOICE_BODY[i];
    }
    let tail_len = INVOICE_BODY.len() - SPLIT;
    let mut tail: [u8; SIGNED_MAX_LEN] = [0; SIGNED_MAX_LEN];
    for i in 0..tail_len {
        tail[i] = INVOICE_BODY[SPLIT + i];
    }

    let digest = partial_sha256_var_end(
        partial_sha256_var_start(prefix),
        tail,
        tail_len as u64,
        INVOICE_BODY.len() as u64,
    );
    assert(digest == INVOICE_BH, "moved split reaches a different digest");

    let mut hidden: u32 = 0;
    for i in 0..SPLIT {
        if INVOICE_BODY[i] == POUND {
            hidden += 1;
        }
    }
    let mut scannable: u32 = 0;
    for i in 0..tail_len {
        if tail[i] == POUND {
            scannable += 1;
        }
    }
    assert_eq(hidden, 6);
    assert_eq(scannable, 3);
}

/// The same witness through `verify_body`: the hash check passes and the obligation is what fails.
#[test(should_fail_with = "pre-hashed prefix would hide a text part from the scan")]
fn rejects_a_pre_hashed_prefix() {
    let mut prefix: [u8; SPLIT] = [0; SPLIT];
    for i in 0..SPLIT {
        prefix[i] = INVOICE_BODY[i];
    }
    let tail_len = INVOICE_BODY.len() - SPLIT;
    let mut tail: [u8; SIGNED_MAX_LEN] = [0; SIGNED_MAX_LEN];
    for i in 0..tail_len {
        tail[i] = INVOICE_BODY[SPLIT + i];
    }

    let witness = BodyWitness {
        prefix_state: partial_sha256_var_start(prefix),
        prefix_blocks: SPLIT / 64,
        tail: BoundedVec::from_parts(tail, tail_len),
    };
    let _ = verify_body(witness, INVOICE_BH);
}

/// With no prefix the midstate is the IV, so a stale one cannot be smuggled past the hash check.
#[test]
fn ignores_a_stale_prefix_state_when_there_is_no_prefix() {
    let witness = BodyWitness {
        prefix_state: [7; 8],
        prefix_blocks: 0,
        tail: BoundedVec::from_parts(padded(RELAXED_BODY), RELAXED_BODY.len()),
    };
    let _ = verify_body(witness, RELAXED_BH);
}

/// Only `0..len` is hashed, so the prover picks everything after it for free. A planted "£999.99"
/// past the length is a figure the signature never covered, and the sealed window must not carry
/// it. Driven straight at `seal` because no BoundedVec constructor is involved on the ABI path the
/// prover actually uses.
#[test]
fn seal_drops_a_figure_planted_past_the_length() {
    let mut storage = padded(RELAXED_BODY);
    let planted = [POUND, 57, 57, 57, 46, 57, 57];
    for i in 0..planted.len() {
        storage[RELAXED_BODY.len() + i] = planted[i];
    }

    let sealed = seal(storage, RELAXED_BODY.len()).storage();
    for i in 0..planted.len() {
        assert_eq(sealed[RELAXED_BODY.len() + i], 0);
    }
    for i in 0..RELAXED_BODY.len() {
        assert_eq(sealed[i], RELAXED_BODY[i]);
    }
}

/// The same planting carried on into the classifier. `classify::at` reads the backing array with
/// no length test of its own, so `seal` is the only thing between a prover-chosen byte and the
/// candidate set. Weakening the seal fails here rather than somewhere a reviewer has to reason
/// about.
#[test]
fn a_figure_planted_past_the_length_is_not_a_candidate() {
    let mut storage = padded(RELAXED_BODY);
    let planted = [POUND, 57, 57, 57, 46, 57, 57]; // "£999.99"
    for i in 0..planted.len() {
        storage[RELAXED_BODY.len() + i] = planted[i];
    }

    // Every byte of the plant, because the scan starts a figure at its first DIGIT and the
    // currency is the document's rather than the byte beside it.
    let sealed = seal(storage, RELAXED_BODY.len());
    for k in 0..planted.len() {
        let (hit, _) = crate::classify::scan_candidate(sealed, RELAXED_BODY.len() + k, GBP);
        assert(!hit, "a figure past the signed length reached the candidate scan");
    }
}

#[test]
fn verify_body_returns_a_sealed_window() {
    let scanned = verify_body(
        no_prefix(padded(RELAXED_BODY), RELAXED_BODY.len()),
        RELAXED_BH,
    );
    let storage = scanned.storage();
    for i in RELAXED_BODY.len()..SIGNED_MAX_LEN {
        assert_eq(storage[i], 0);
    }
}

#[test]
fn empty_prefix_discharges_the_obligation() {
    assert_prefix_holds_no_candidates(whole(RELAXED_BODY));
}

#[test(should_fail_with = "pre-hashed prefix would hide a text part from the scan")]
fn one_pre_hashed_block_does_not() {
    let mut witness = whole(RELAXED_BODY);
    witness.prefix_blocks = 1;
    assert_prefix_holds_no_candidates(witness);
}

/// `relaxed-relaxed` signature 0, canonicalised body and its `bh=`.
pub global RELAXED_BODY: [u8; 47] = [
    89, 111, 117, 114, 32, 77, 97, 114, 99, 104, 32, 115, 116, 97, 116, 101, 109, 101, 110, 116, 32,
    105, 115, 32, 97, 116, 116, 97, 99, 104, 101, 100, 46, 13, 10, 84, 101, 108, 99, 111, 109, 32,
    76, 116, 100, 13, 10,
];
pub global RELAXED_BH: [u8; 32] = [
    50, 217, 178, 142, 29, 17, 177, 8, 61, 69, 45, 249, 69, 4, 64, 214, 249, 53, 183, 180, 69, 25,
    183, 254, 233, 64, 191, 195, 99, 62, 233, 0,
];

/// `relaxed-simple` signature 0, canonicalised body and its `bh=`.
pub global SIMPLE_BODY: [u8; 50] = [
    89, 111, 117, 114, 32, 77, 97, 114, 99, 104, 32, 115, 116, 97, 116, 101, 109, 101, 110, 116, 32,
    105, 115, 32, 97, 116, 116, 97, 99, 104, 101, 100, 46, 32, 32, 13, 10, 84, 101, 108, 99, 111,
    109, 32, 76, 116, 100, 9, 13, 10,
];
pub global SIMPLE_BH: [u8; 32] = [
    80, 90, 160, 231, 183, 226, 156, 150, 54, 67, 128, 110, 15, 121, 250, 245, 111, 211, 200, 119,
    171, 114, 230, 200, 55, 56, 229, 162, 207, 111, 211, 251,
];

/// `two-signatures` signature 0, canonicalised body and its `bh=`.
pub global SHORT_BODY: [u8; 19] =
    [65, 32, 100, 105, 102, 102, 101, 114, 101, 110, 116, 32, 98, 111, 100, 121, 46, 13, 10];
pub global SHORT_BH: [u8; 32] = [
    57, 18, 161, 149, 141, 194, 119, 53, 20, 71, 254, 154, 205, 82, 249, 22, 74, 50, 197, 110, 215,
    245, 179, 101, 115, 1, 231, 3, 235, 198, 218, 84,
];

/// `invoice-nine-figures` signature 0, canonicalised body and its `bh=`.
pub global INVOICE_BODY: [u8; 972] = [
    60, 104, 116, 109, 108, 62, 60, 98, 111, 100, 121, 32, 115, 116, 121, 108, 101, 61, 34, 102,
    111, 110, 116, 45, 102, 97, 109, 105, 108, 121, 58, 65, 114, 105, 97, 108, 44, 115, 97, 110,
    115, 45, 115, 101, 114, 105, 102, 34, 62, 13, 10, 60, 104, 49, 62, 84, 101, 108, 99, 111, 109,
    32, 76, 116, 100, 60, 47, 104, 49, 62, 13, 10, 60, 112, 62, 73, 110, 118, 111, 105, 99, 101, 32,
    35, 84, 67, 45, 50, 48, 50, 54, 45, 48, 52, 52, 49, 55, 60, 47, 112, 62, 13, 10, 60, 112, 62,
    66, 105, 108, 108, 105, 110, 103, 32, 112, 101, 114, 105, 111, 100, 32, 49, 32, 116, 111, 32,
    51, 49, 32, 77, 97, 114, 99, 104, 32, 50, 48, 50, 54, 60, 47, 112, 62, 13, 10, 60, 116, 97, 98,
    108, 101, 32, 99, 101, 108, 108, 112, 97, 100, 100, 105, 110, 103, 61, 34, 54, 34, 62, 13, 10,
    60, 116, 114, 62, 60, 116, 100, 62, 66, 117, 115, 105, 110, 101, 115, 115, 32, 98, 114, 111, 97,
    100, 98, 97, 110, 100, 44, 32, 49, 50, 32, 109, 111, 110, 116, 104, 32, 116, 101, 114, 109, 60,
    47, 116, 100, 62, 60, 116, 100, 62, 163, 52, 50, 57, 46, 48, 48, 60, 47, 116, 100, 62, 60, 47,
    116, 114, 62, 13, 10, 60, 116, 114, 62, 60, 116, 100, 62, 77, 97, 110, 97, 103, 101, 100, 32,
    114, 111, 117, 116, 101, 114, 32, 114, 101, 110, 116, 97, 108, 60, 47, 116, 100, 62, 60, 116,
    100, 62, 163, 49, 54, 53, 46, 48, 48, 60, 47, 116, 100, 62, 60, 47, 116, 114, 62, 13, 10, 60,
    116, 114, 62, 60, 116, 100, 62, 83, 116, 97, 116, 105, 99, 32, 73, 80, 32, 98, 108, 111, 99,
    107, 60, 47, 116, 100, 62, 60, 116, 100, 62, 163, 49, 54, 46, 48, 48, 60, 47, 116, 100, 62, 60,
    47, 116, 114, 62, 13, 10, 60, 116, 114, 62, 60, 116, 100, 62, 79, 117, 116, 32, 111, 102, 32,
    104, 111, 117, 114, 115, 32, 115, 117, 112, 112, 111, 114, 116, 60, 47, 116, 100, 62, 60, 116,
    100, 62, 163, 50, 52, 46, 48, 48, 60, 47, 116, 100, 62, 60, 47, 116, 114, 62, 13, 10, 60, 116,
    114, 62, 60, 116, 100, 62, 83, 117, 98, 116, 111, 116, 97, 108, 60, 47, 116, 100, 62, 60, 116,
    100, 62, 163, 54, 51, 52, 46, 48, 48, 60, 47, 116, 100, 62, 60, 47, 116, 114, 62, 13, 10, 60,
    116, 114, 62, 60, 116, 100, 62, 86, 65, 84, 32, 97, 116, 32, 50, 48, 37, 60, 47, 116, 100, 62,
    60, 116, 100, 62, 163, 49, 50, 54, 46, 56, 48, 60, 47, 116, 100, 62, 60, 47, 116, 114, 62, 13,
    10, 60, 116, 114, 62, 60, 116, 100, 62, 60, 115, 116, 114, 111, 110, 103, 62, 84, 111, 116, 97,
    108, 32, 100, 117, 101, 60, 47, 115, 116, 114, 111, 110, 103, 62, 60, 47, 116, 100, 62, 60, 116,
    100, 62, 60, 115, 116, 114, 111, 110, 103, 62, 163, 55, 54, 48, 46, 56, 48, 60, 47, 115, 116,
    114, 111, 110, 103, 62, 60, 47, 116, 100, 62, 60, 47, 116, 114, 62, 13, 10, 60, 47, 116, 97, 98,
    108, 101, 62, 13, 10, 60, 100, 105, 118, 32, 115, 116, 121, 108, 101, 61, 34, 109, 97, 114, 103,
    105, 110, 45, 116, 111, 112, 58, 49, 56, 112, 120, 59, 112, 97, 100, 100, 105, 110, 103, 58, 49,
    50, 112, 120, 59, 98, 111, 114, 100, 101, 114, 58, 49, 112, 120, 32, 115, 111, 108, 105, 100,
    32, 35, 99, 99, 99, 99, 99, 99, 59, 98, 97, 99, 107, 103, 114, 111, 117, 110, 100, 58, 35, 102,
    54, 102, 54, 102, 54, 34, 62, 13, 10, 65, 109, 111, 117, 110, 116, 32, 100, 117, 101, 32, 98,
    121, 32, 49, 52, 32, 65, 112, 114, 105, 108, 32, 50, 48, 50, 54, 58, 32, 163, 55, 54, 48, 46,
    56, 48, 13, 10, 60, 47, 100, 105, 118, 62, 13, 10, 60, 112, 62, 80, 97, 121, 32, 98, 121, 32,
    98, 97, 110, 107, 32, 116, 114, 97, 110, 115, 102, 101, 114, 32, 113, 117, 111, 116, 105, 110,
    103, 32, 116, 104, 101, 32, 105, 110, 118, 111, 105, 99, 101, 32, 110, 117, 109, 98, 101, 114,
    46, 32, 76, 97, 116, 101, 32, 112, 97, 121, 109, 101, 110, 116, 32, 99, 97, 114, 114, 105, 101,
    115, 32, 105, 110, 116, 101, 114, 101, 115, 116, 32, 97, 116, 32, 116, 104, 101, 13, 10, 115,
    116, 97, 116, 117, 116, 111, 114, 121, 32, 114, 97, 116, 101, 46, 32, 79, 117, 114, 32, 114,
    101, 103, 105, 115, 116, 101, 114, 101, 100, 32, 111, 102, 102, 105, 99, 101, 32, 105, 115, 32,
    52, 32, 87, 104, 97, 114, 102, 32, 82, 111, 97, 100, 44, 32, 66, 114, 105, 115, 116, 111, 108,
    46, 32, 67, 111, 109, 112, 97, 110, 121, 32, 110, 117, 109, 98, 101, 114, 32, 48, 57, 57, 49,
    50, 56, 52, 55, 46, 60, 47, 112, 62, 13, 10, 60, 112, 62, 66, 97, 108, 97, 110, 99, 101, 32,
    100, 117, 101, 32, 163, 55, 54, 48, 46, 56, 48, 46, 32, 84, 104, 97, 110, 107, 32, 121, 111,
    117, 32, 102, 111, 114, 32, 121, 111, 117, 114, 32, 98, 117, 115, 105, 110, 101, 115, 115, 46,
    60, 47, 112, 62, 13, 10, 60, 47, 98, 111, 100, 121, 62, 60, 47, 104, 116, 109, 108, 62, 13, 10,
];
pub global INVOICE_BH: [u8; 32] = [
    164, 61, 160, 44, 84, 68, 74, 210, 144, 71, 122, 88, 250, 120, 45, 219, 182, 250, 128, 105, 89,
    169, 20, 170, 224, 62, 69, 33, 100, 4, 106, 33,
];
