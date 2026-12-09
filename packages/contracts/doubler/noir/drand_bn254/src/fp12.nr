use bignum::{BigNum, BN254_Fq};
use bignum::bignum::evaluate_quadratic_expression;

pub type Fq = BN254_Fq;

pub struct Fp2 {
    pub c0: Fq,
    pub c1: Fq,
}

pub struct Fp12 {
    pub c: [Fp2; 6],
}

pub fn fq(limbs: [u128; 3]) -> Fq {
    Fq::from_limbs(limbs)
}

pub fn fp2_from_limbs(v: [[u128; 3]; 2]) -> Fp2 {
    Fp2 { c0: fq(v[0]), c1: fq(v[1]) }
}

pub fn fp12_from_limbs(v: [[[u128; 3]; 2]; 6]) -> Fp12 {
    Fp12 { c: v.map(|x| fp2_from_limbs(x)) }
}

pub fn fp12_to_limbs(a: Fp12) -> [[[u128; 3]; 2]; 6] {
    a.c.map(|x| [x.c0.get_limbs(), x.c1.get_limbs()])
}

pub fn fp12_one() -> Fp12 {
    let zero = Fp2 { c0: Fq::zero(), c1: Fq::zero() };
    let mut c = [zero; 6];
    c[0] = Fp2 { c0: Fq::one(), c1: Fq::zero() };
    Fp12 { c }
}

unconstrained fn __f2add(x: Fp2, y: Fp2) -> Fp2 {
    Fp2 { c0: x.c0.__add(y.c0), c1: x.c1.__add(y.c1) }
}

unconstrained fn __f2mul(x: Fp2, y: Fp2) -> Fp2 {
    Fp2 { c0: x.c0.__mul(y.c0).__sub(x.c1.__mul(y.c1)), c1: x.c0.__mul(y.c1).__add(x.c1.__mul(y.c0)) }
}

unconstrained fn __f2xi(x: Fp2) -> Fp2 {
    let nine = Fq::from_limbs([9, 0, 0]);
    Fp2 { c0: x.c0.__mul(nine).__sub(x.c1), c1: x.c0.__add(x.c1.__mul(nine)) }
}

unconstrained fn __mul_sparse<let NB: u32>(a: Fp12, idx: [u32; NB], b: [Fp2; NB], add_a: bool) -> Fp12 {
    let zero = Fp2 { c0: Fq::zero(), c1: Fq::zero() };
    let mut acc = [zero; 11];
    for i in 0..6 {
        for t in 0..NB {
            acc[i + idx[t]] = __f2add(acc[i + idx[t]], __f2mul(a.c[i], b[t]));
        }
    }
    let mut out = [zero; 6];
    for k in 0..6 {
        out[k] = acc[k];
        if k + 6 < 11 {
            out[k] = __f2add(out[k], __f2xi(acc[k + 6]));
        }
        if add_a {
            out[k] = __f2add(out[k], a.c[k]);
        }
    }
    Fp12 { c: out }
}

/// Constrains r == a * (add_a ? 1 : 0) + a * sum_t b[t] w^idx[t] in Fp2[w]/(w^6 - xi), where bx[t] = xi * b[t].
fn assert_mul_sparse<let NB: u32, let NP: u32>(a: Fp12, idx: [u32; NB], b: [Fp2; NB], bx: [Fp2; NB], add_a: bool, r: Fp12) {
    for k in 0..6 {
        let mut lr: [[Fq; 1]; NP] = [[Fq::zero()]; NP];
        let mut lfr: [[bool; 1]; NP] = [[false]; NP];
        let mut rr: [[Fq; 1]; NP] = [[Fq::zero()]; NP];
        let mut li: [[Fq; 1]; NP] = [[Fq::zero()]; NP];
        let mut ri: [[Fq; 1]; NP] = [[Fq::zero()]; NP];
        for t in 0..NB {
            let i = (k + 6 - idx[t]) % 6;
            let bb = if i + idx[t] >= 6 { bx[t] } else { b[t] };
            lr[2 * t] = [a.c[i].c0];
            rr[2 * t] = [bb.c0];
            lr[2 * t + 1] = [a.c[i].c1];
            rr[2 * t + 1] = [bb.c1];
            lfr[2 * t + 1] = [true];
            li[2 * t] = [a.c[i].c0];
            ri[2 * t] = [bb.c1];
            li[2 * t + 1] = [a.c[i].c1];
            ri[2 * t + 1] = [bb.c0];
        }
        let base0 = if add_a { a.c[k].c0 } else { Fq::zero() };
        let base1 = if add_a { a.c[k].c1 } else { Fq::zero() };
        evaluate_quadratic_expression(lr, lfr, rr, [[false]; NP], [base0, r.c[k].c0], [false, true]);
        evaluate_quadratic_expression(li, [[false]; NP], ri, [[false]; NP], [base1, r.c[k].c1], [false, true]);
    }
}

pub fn xi_fp2(b: Fp2) -> Fp2 {
    // Safety: both coordinates are constrained just below.
    let x = unsafe { __f2xi(b) };
    let nine = Fq::from_limbs([9, 0, 0]);
    evaluate_quadratic_expression([[b.c0]], [[false]], [[nine]], [[false]], [b.c1, x.c0], [true, true]);
    evaluate_quadratic_expression([[b.c1]], [[false]], [[nine]], [[false]], [b.c0, x.c1], [false, true]);
    x
}

pub fn xi_fp12(a: Fp12) -> [Fp2; 6] {
    a.c.map(|v| xi_fp2(v))
}

global DENSE: [u32; 6] = [0, 1, 2, 3, 4, 5];

/// a * b where ax = xi * b coefficients (pass xi_fp12(b)).
pub fn mul_with_xi(a: Fp12, b: Fp12, bx: [Fp2; 6]) -> Fp12 {
    // Safety: the product is constrained by assert_mul_sparse.
    let r = unsafe { __mul_sparse(a, DENSE, b.c, false) };
    assert_mul_sparse::<6, 12>(a, DENSE, b.c, bx, false, r);
    r
}

pub fn mul(a: Fp12, b: Fp12) -> Fp12 {
    mul_with_xi(a, b, xi_fp12(b))
}

pub fn assert_mul_eq(a: Fp12, b: Fp12, r: Fp12) {
    assert_mul_sparse::<6, 12>(a, DENSE, b.c, xi_fp12(b), false, r);
}

pub fn sqr(a: Fp12) -> Fp12 {
    mul(a, a)
}

/// Line l = 1 + l1 w + l3 w^3, given l1, l3 and their xi multiples.
pub fn mul_by_line(a: Fp12, l: [Fp2; 2], lx: [Fp2; 2]) -> Fp12 {
    // Safety: the product is constrained by assert_mul_sparse.
    let r = unsafe { __mul_sparse(a, [1, 3], l, true) };
    assert_mul_sparse::<2, 4>(a, [1, 3], l, lx, true, r);
    r
}

unconstrained fn __frob(a: Fp12, gamma: [Fp2; 6], conj: bool) -> Fp12 {
    let mut out = a.c;
    for i in 0..6 {
        let c = if conj { Fp2 { c0: a.c[i].c0, c1: a.c[i].c1.__neg() } } else { a.c[i] };
        out[i] = __f2mul(c, gamma[i]);
    }
    Fp12 { c: out }
}

/// a^(p^k) with gamma[i] = xi^(i (p^k - 1) / 6); odd k conjugates each coefficient.
pub fn frobenius(a: Fp12, gamma_limbs: [[[u128; 3]; 2]; 6], conj: bool) -> Fp12 {
    let gamma = gamma_limbs.map(|g| fp2_from_limbs(g));
    // Safety: constrained below.
    let r = unsafe { __frob(a, gamma, conj) };
    for i in 0..6 {
        let x = a.c[i];
        let g = gamma[i];
        evaluate_quadratic_expression([[x.c0], [x.c1]], [[false], [!conj]], [[g.c0], [g.c1]], [[false], [false]], [r.c[i].c0], [true]);
        evaluate_quadratic_expression([[x.c0], [x.c1]], [[false], [conj]], [[g.c1], [g.c0]], [[false], [false]], [r.c[i].c1], [true]);
    }
    r
}

pub fn select3(i: u8, a: [[[u128; 3]; 2]; 6], b: [[[u128; 3]; 2]; 6], c: [[[u128; 3]; 2]; 6]) -> Fp12 {
    assert(i < 3, "s index out of range");
    let mut out = a;
    for k in 0..6 {
        for j in 0..2 {
            for l in 0..3 {
                out[k][j][l] = if i == 0 { a[k][j][l] } else if i == 1 { b[k][j][l] } else { c[k][j][l] };
            }
        }
    }
    fp12_from_limbs(out)
}
