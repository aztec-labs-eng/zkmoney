use bignum::{BigNum};
use bignum::bignum::evaluate_quadratic_expression;
use crate::constants::{G2_LINES, GAMMA1, GAMMA2, GAMMA3, NUM_STEPS, PK_LINES, ROOT27, ROOT27_SQ, STEP_KIND};
use crate::fp12::{
    assert_mul_eq, Fp12, Fp2, fp2_from_limbs, fp12_one, frobenius, Fq, mul, mul_by_line, mul_with_xi, select3, sqr,
    xi_fp12,
};

/// Evaluation of a precomputed line at P: returns ([l1, l3], [xi l1, xi l3]) where
/// l1 = -lambda * (x/y) and l3 = mu * (1/y).
fn eval_line(line: [[[u128; 3]; 2]; 4], xo: Fq, iy: Fq) -> ([Fp2; 2], [Fp2; 2]) {
    let lam = fp2_from_limbs(line[0]);
    let lamx = fp2_from_limbs(line[1]);
    let mu = fp2_from_limbs(line[2]);
    let mux = fp2_from_limbs(line[3]);
    // Safety: each coordinate is constrained just below.
    let (l1, l1x, l3, l3x) = unsafe { __eval_line(lam, lamx, mu, mux, xo, iy) };
    scale(lam, xo, l1, true);
    scale(lamx, xo, l1x, true);
    scale(mu, iy, l3, false);
    scale(mux, iy, l3x, false);
    ([l1, l3], [l1x, l3x])
}

unconstrained fn __eval_line(lam: Fp2, lamx: Fp2, mu: Fp2, mux: Fp2, xo: Fq, iy: Fq) -> (Fp2, Fp2, Fp2, Fp2) {
    (
        Fp2 { c0: lam.c0.__mul(xo).__neg(), c1: lam.c1.__mul(xo).__neg() },
        Fp2 { c0: lamx.c0.__mul(xo).__neg(), c1: lamx.c1.__mul(xo).__neg() },
        Fp2 { c0: mu.c0.__mul(iy), c1: mu.c1.__mul(iy) },
        Fp2 { c0: mux.c0.__mul(iy), c1: mux.c1.__mul(iy) },
    )
}

/// Constrains out == (negate ? -1 : 1) * k * s for a constant k.
fn scale(k: Fp2, s: Fq, out: Fp2, negate: bool) {
    evaluate_quadratic_expression([[s]], [[negate]], [[k.c0]], [[false]], [out.c0], [true]);
    evaluate_quadratic_expression([[s]], [[negate]], [[k.c1]], [[false]], [out.c1], [true]);
}

unconstrained fn __line_inputs(x: Fq, y: Fq, negate_y: bool) -> (Fq, Fq) {
    let yy = if negate_y { y.__neg() } else { y };
    let iy = yy.__invmod();
    (x.__mul(iy), iy)
}

/// For P = (x, y) (or (x, -y) when negate_y), returns (x/y', 1/y').
fn line_inputs(x: Fq, y: Fq, negate_y: bool) -> (Fq, Fq) {
    // Safety: constrained just below.
    let (xo, iy) = unsafe { __line_inputs(x, y, negate_y) };
    // y' * iy == 1
    evaluate_quadratic_expression([[y]], [[negate_y]], [[iy]], [[false]], [Fq::one()], [true]);
    // y' * xo == x
    evaluate_quadratic_expression([[y]], [[negate_y]], [[xo]], [[false]], [x], [true]);
    (xo, iy)
}

/// Steps in the Miller loop.
pub global LOOP_STEPS: u32 = NUM_STEPS;

/// The values the Miller loop reads off the signature and the message point: (x/y, 1/y) of -sig, then of h.
pub fn loop_inputs(sig: (Fq, Fq), h: (Fq, Fq)) -> [Fq; 4] {
    let (xo1, iy1) = line_inputs(sig.0, sig.1, true);
    let (xo2, iy2) = line_inputs(h.0, h.1, false);
    [xo1, iy1, xo2, iy2]
}

/// Steps START to START + LEN of the Miller loop, carrying its running value f. Running the steps in pieces gives
/// the same f as running them at once, so a prover can split the loop into smaller circuits.
pub fn miller_steps<let START: u32, let LEN: u32>(f: Fp12, inputs: [Fq; 4], c: Fp12, c_inv: Fp12) -> Fp12 {
    let cx = xi_fp12(c);
    let cinvx = xi_fp12(c_inv);
    let mut f = f;
    for i in 0..LEN {
        let s = START + i;
        let kind = STEP_KIND[s];
        if kind == 0 {
            f = sqr(f);
        }
        let (l, lx) = eval_line(G2_LINES[s], inputs[0], inputs[1]);
        f = mul_by_line(f, l, lx);
        let (l, lx) = eval_line(PK_LINES[s], inputs[2], inputs[3]);
        f = mul_by_line(f, l, lx);
        if kind == 1 {
            f = mul_with_xi(f, c_inv, cinvx);
        } else if kind == 2 {
            f = mul_with_xi(f, c, cx);
        }
    }
    f
}

/// The residue check that closes the loop: ML * s == c^(6x + 2 + p - p^2 + p^3), with c * c_inv == 1. The loop
/// must start from f = c_inv.
pub fn final_check(f: Fp12, c: Fp12, c_inv: Fp12, s_idx: u8) {
    assert_mul_eq(c, c_inv, fp12_one());
    let s = select3(s_idx, fp12_one_limbs(), ROOT27, ROOT27_SQ);
    let lhs = mul(mul(f, s), frobenius(c, GAMMA2, false));
    let rhs = frobenius(c, GAMMA1, true);
    assert_mul_eq(rhs, frobenius(c, GAMMA3, true), lhs);
}

/// Checks e(-sig, g2) * e(h, pk) == 1 through the residue witness c of eprint 2024/640:
/// ML(...) * s == c^(6x + 2 + p - p^2 + p^3) with s one of three fixed 27th roots of unity.
pub fn check_pairing(sig: (Fq, Fq), h: (Fq, Fq), c: Fp12, c_inv: Fp12, s_idx: u8) {
    let f = miller_steps::<0, NUM_STEPS>(c_inv, loop_inputs(sig, h), c, c_inv);
    final_check(f, c, c_inv, s_idx);
}

fn fp12_one_limbs() -> [[[u128; 3]; 2]; 6] {
    let mut out = [[[0; 3]; 2]; 6];
    out[0][0][0] = 1;
    out
}

#[test]
fn test_one_is_one() {
    let one = fp12_one();
    let r = sqr(one);
    assert(r.c[0].c0 == Fq::one());
}
