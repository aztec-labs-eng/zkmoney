use bignum::BigNum;
use crate::constants::{DST, SVDW_C1, SVDW_C2, SVDW_C3, SVDW_C4, TWO_POW_128, TWO_POW_256};
use crate::fp12::{fq, Fq};
use keccak256::keccak256;

/// expand_message_xmd (RFC 9380, section 5.3.1) with keccak256 and a 96-byte output.
fn expand_message(msg: [u8; 32]) -> [u8; 96] {
    let mut first = [0u8; 215];
    for i in 0..32 {
        first[136 + i] = msg[i];
    }
    first[168] = 0;
    first[169] = 96;
    first[170] = 0;
    for i in 0..43 {
        first[171 + i] = DST[i];
    }
    first[214] = 43;
    let b0 = keccak256(first, 215);

    let mut out = [0u8; 96];
    let mut prev = [0u8; 32];
    for i in 0..3 {
        let mut block = [0u8; 77];
        for j in 0..32 {
            block[j] = if i == 0 { b0[j] } else { b0[j] ^ prev[j] };
        }
        block[32] = (i + 1) as u8;
        for j in 0..43 {
            block[33 + j] = DST[j];
        }
        block[76] = 43;
        prev = keccak256(block, 77);
        for j in 0..32 {
            out[32 * i + j] = prev[j];
        }
    }
    out
}

/// A 16-byte big-endian chunk as an Fq element (< 2^128, so already in range).
fn chunk_to_fq(bytes: [u8; 96], start: u32) -> Fq {
    let mut lo: u128 = 0;
    for i in 1..16 {
        lo = lo * 256 + bytes[start + i] as u128;
    }
    fq([lo, bytes[start] as u128, 0])
}

/// The 48-byte big-endian integer at start, reduced mod p, as a canonical Fq.
fn os2ip_mod_p(bytes: [u8; 96], start: u32) -> Fq {
    let hi = chunk_to_fq(bytes, start);
    let mid = chunk_to_fq(bytes, start + 16);
    let lo = chunk_to_fq(bytes, start + 32);
    let u = hi * fq(TWO_POW_256) + mid * fq(TWO_POW_128) + lo;
    u.validate_in_field();
    u
}

fn parity(x: Fq) -> bool {
    x.validate_in_field();
    let limb0 = x.get_limbs()[0];
    (limb0 % 2) == 1
}

fn curve_rhs(x: Fq) -> Fq {
    x * x * x + fq([3, 0, 0])
}

unconstrained fn __svdw_hints(gx1: Fq, gx2: Fq, gx3: Fq) -> (u8, Fq, Fq, Fq) {
    let s1 = gx1.__sqrt();
    let s2 = gx2.__sqrt();
    if s1.is_some() {
        (1, s1.unwrap(), Fq::one(), Fq::one())
    } else if s2.is_some() {
        (2, s2.unwrap(), gx1.__neg().__sqrt().unwrap(), Fq::one())
    } else {
        (3, gx3.__sqrt().unwrap(), gx1.__neg().__sqrt().unwrap(), gx2.__neg().__sqrt().unwrap())
    }
}

/// Shallue-van de Woestijne map to BN254 G1 (RFC 9380, section 6.6.1), matching drand's kyber implementation.
fn map_to_point(u: Fq) -> (Fq, Fq) {
    let one = Fq::one();
    let tv1 = u * u * fq(SVDW_C1);
    let tv2 = one + tv1;
    let tv1 = one - tv1;
    let tv3 = one / (tv1 * tv2);
    let tv5 = u * tv1 * tv3 * fq(SVDW_C3);
    let x1 = fq(SVDW_C2) - tv5;
    let x2 = fq(SVDW_C2) + tv5;
    let tv8 = tv2 * tv2 * tv3;
    let x3 = one + fq(SVDW_C4) * tv8 * tv8;

    let gx1 = curve_rhs(x1);
    let gx2 = curve_rhs(x2);
    let gx3 = curve_rhs(x3);
    // Safety: every hint is checked below. -1 is a non-residue mod p, so a nonzero z with z^2 == -g(x)
    // proves g(x) is not a square, which forces the RFC's choice of the first square candidate.
    let (e, y, z1, z2) = unsafe { __svdw_hints(gx1, gx2, gx3) };
    assert((e >= 1) & (e <= 3), "bad svdw branch");
    let t1 = if e >= 2 { Fq::zero() - gx1 } else { one };
    let t2 = if e == 3 { Fq::zero() - gx2 } else { one };
    assert(z1 * z1 == t1, "x1 not proven non-square");
    assert(z2 * z2 == t2, "x2 not proven non-square");
    z1.assert_is_not_zero();
    z2.assert_is_not_zero();

    let x = if e == 1 { x1 } else if e == 2 { x2 } else { x3 };
    let gx = if e == 1 { gx1 } else if e == 2 { gx2 } else { gx3 };
    assert(y * y == gx, "bad sqrt");
    let y = if parity(y) == parity(u) { y } else { Fq::zero() - y };
    (x, y)
}

/// drand evmnet's message point for a round: hash_to_curve(keccak256(round as u64 big-endian)).
pub fn hash_round(round: u64) -> (Fq, Fq) {
    let round_bytes: [u8; 8] = (round as Field).to_be_bytes();
    let msg = keccak256(round_bytes, 8);
    let uniform = expand_message(msg);
    let (x0, y0) = map_to_point(os2ip_mod_p(uniform, 0));
    let (x1, y1) = map_to_point(os2ip_mod_p(uniform, 48));
    let lambda = (y1 - y0) / (x1 - x0);
    let x = lambda * lambda - x0 - x1;
    let y = lambda * (x0 - x) - y0;
    (x, y)
}
