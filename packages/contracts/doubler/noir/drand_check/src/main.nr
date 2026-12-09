use bignum::BigNum;
use drand_bn254::{fp12_from_limbs, Fq, verify_beacon};

fn main(
    round: pub u64,
    sig_x: [u128; 3],
    sig_y: [u128; 3],
    c: [[[u128; 3]; 2]; 6],
    c_inv: [[[u128; 3]; 2]; 6],
    s_idx: u8,
) {
    verify_beacon(round, Fq::from_limbs(sig_x), Fq::from_limbs(sig_y), fp12_from_limbs(c), fp12_from_limbs(c_inv), s_idx);
}
