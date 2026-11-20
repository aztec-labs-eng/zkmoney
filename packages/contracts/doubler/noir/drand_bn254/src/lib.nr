pub mod constants;
mod fp12;
mod hash_to_curve;
mod pairing;

pub mod test_vectors;

pub use fp12::{Fp12, fp12_from_limbs, fp12_to_limbs, Fq};
pub use pairing::{final_check, LOOP_STEPS, miller_steps};
use bignum::BigNum;

/// Verifies a drand evmnet beacon: sig is the BLS signature on G1 for the round, and (c, c_inv, s_idx) is the
/// pairing residue witness. The signature must be canonical and on the curve, so each round has exactly one
/// accepted (sig_x, sig_y), and the caller can derive randomness from it.
pub fn verify_beacon(round: u64, sig_x: Fq, sig_y: Fq, c: Fp12, c_inv: Fp12, s_idx: u8) {
    let inputs = beacon_inputs(round, sig_x, sig_y);
    let f = miller_steps::<0, LOOP_STEPS>(c_inv, inputs, c, c_inv);
    final_check(f, c, c_inv, s_idx);
}

/// The first piece of verify_beacon: checks the signature is canonical and on the curve, hashes the round to its
/// message point, and returns the Miller loop's inputs. miller_steps over every step from f = c_inv, then
/// final_check, completes the verification.
pub fn beacon_inputs(round: u64, sig_x: Fq, sig_y: Fq) -> [Fq; 4] {
    sig_x.validate_in_field();
    sig_y.validate_in_field();
    assert(sig_y * sig_y == sig_x * sig_x * sig_x + Fq::from_limbs([3, 0, 0]), "signature not on curve");
    pairing::loop_inputs((sig_x, sig_y), hash_to_curve::hash_round(round))
}

#[test]
fn test_hash_round_matches_reference() {
    let (x, y) = hash_to_curve::hash_round(test_vectors::ROUND_1000);
    let (ex, ey) = test_vectors::hash_1000();
    assert(x == ex);
    assert(y == ey);
    let (x, y) = hash_to_curve::hash_round(test_vectors::ROUND_2000000);
    let (ex, ey) = test_vectors::hash_2000000();
    assert(x == ex);
    assert(y == ey);
}

#[test]
fn test_verify_round_1000() {
    let (sx, sy) = test_vectors::sig_1000();
    verify_beacon(1000, sx, sy, test_vectors::c_1000(), test_vectors::c_inv_1000(), test_vectors::S_IDX_1000);
}

#[test]
fn test_verify_round_2000000() {
    let (sx, sy) = test_vectors::sig_2000000();
    verify_beacon(
        2000000,
        sx,
        sy,
        test_vectors::c_2000000(),
        test_vectors::c_inv_2000000(),
        test_vectors::S_IDX_2000000,
    );
}

#[test(should_fail)]
fn test_rejects_wrong_round() {
    let (sx, sy) = test_vectors::sig_1000();
    verify_beacon(1001, sx, sy, test_vectors::c_1000(), test_vectors::c_inv_1000(), test_vectors::S_IDX_1000);
}

#[test(should_fail)]
fn test_rejects_other_rounds_signature() {
    let (sx, sy) = test_vectors::sig_2000000();
    verify_beacon(1000, sx, sy, test_vectors::c_1000(), test_vectors::c_inv_1000(), test_vectors::S_IDX_1000);
}

#[test(should_fail)]
fn test_rejects_wrong_s_index() {
    let (sx, sy) = test_vectors::sig_1000();
    let s = (test_vectors::S_IDX_1000 + 1) % 3;
    verify_beacon(1000, sx, sy, test_vectors::c_1000(), test_vectors::c_inv_1000(), s);
}
