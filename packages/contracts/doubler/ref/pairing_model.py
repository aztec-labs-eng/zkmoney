import random
import sys

from py_ecc.optimized_bn128 import FQ, FQ2, FQ12, G1, G2, multiply, neg, normalize, pairing, curve_order as R_ORDER

from drand_ref import P, EVMNET_PK, fetch_round, hash_round, parse_pk, parse_sig

X = 4965661367192848881
LOOP = 6 * X + 2


def naf(n):
    digits = []
    while n > 0:
        if n & 1:
            d = 2 - (n % 4)
            n -= d
        else:
            d = 0
        digits.append(d)
        n //= 2
    return digits[::-1]


LOOP_NAF = naf(LOOP)


# Fp2 = Fp[u]/(u^2+1), elements as (a, b) = a + b u
def f2add(x, y):
    return ((x[0] + y[0]) % P, (x[1] + y[1]) % P)


def f2sub(x, y):
    return ((x[0] - y[0]) % P, (x[1] - y[1]) % P)


def f2mul(x, y):
    return ((x[0] * y[0] - x[1] * y[1]) % P, (x[0] * y[1] + x[1] * y[0]) % P)


def f2neg(x):
    return ((-x[0]) % P, (-x[1]) % P)


def f2conj(x):
    return (x[0], (-x[1]) % P)


def f2inv(x):
    d = pow((x[0] * x[0] + x[1] * x[1]) % P, -1, P)
    return (x[0] * d % P, (-x[1]) * d % P)


def f2pow(x, e):
    r = (1, 0)
    while e:
        if e & 1:
            r = f2mul(r, x)
        x = f2mul(x, x)
        e >>= 1
    return r


XI = (9, 1)
F2ZERO = (0, 0)
F2ONE = (1, 0)


# Fp12 = Fp2[w]/(w^6 - XI), elements as list of 6 Fp2 coefficients of w^0..w^5
def f12mul(a, b):
    acc = [F2ZERO] * 11
    for i in range(6):
        for j in range(6):
            acc[i + j] = f2add(acc[i + j], f2mul(a[i], b[j]))
    return [f2add(acc[k], f2mul(XI, acc[k + 6])) if k + 6 < 11 else acc[k] for k in range(6)]


def f12one():
    return [F2ONE] + [F2ZERO] * 5


def f12eq(a, b):
    return all(x == y for x, y in zip(a, b))


def f12pow(a, e):
    r = f12one()
    while e:
        if e & 1:
            r = f12mul(r, a)
        a = f12mul(a, a)
        e >>= 1
    return r


GAMMA = {}
for k in (1, 2, 3):
    GAMMA[k] = [f2pow(XI, i * (P**k - 1) // 6) for i in range(6)]


def f12frob(a, k):
    out = []
    for i in range(6):
        c = a[i]
        if k % 2 == 1:
            c = f2conj(c)
        out.append(f2mul(c, GAMMA[k][i]))
    return out


def to_pyecc(a):
    c = [0] * 12
    for k in range(6):
        c[k] = (c[k] + a[k][0] - 9 * a[k][1]) % P
        c[k + 6] = (c[k + 6] + a[k][1]) % P
    return FQ12(c)


def from_pyecc(f):
    c = [int(x) for x in f.coeffs]
    out = []
    for k in range(6):
        b = c[k + 6]
        a = (c[k] + 9 * b) % P
        out.append((a, b))
    return out


def f12inv(a):
    return from_pyecc(to_pyecc(a).inv())


# twist curve arithmetic over Fp2 (affine), y^2 = x^3 + 3/XI
def g2_add_affine(T, Q):
    (x1, y1), (x2, y2) = T, Q
    if x1 == x2:
        assert y1 == y2
        lam = f2mul(f2mul((3, 0), f2mul(x1, x1)), f2inv(f2mul((2, 0), y1)))
    else:
        lam = f2mul(f2sub(y2, y1), f2inv(f2sub(x2, x1)))
    x3 = f2sub(f2sub(f2mul(lam, lam), x1), x2)
    y3 = f2sub(f2mul(lam, f2sub(x1, x3)), y1)
    return lam, (x3, y3)


def g2_frob(Q):
    x, y = Q
    return (f2mul(f2conj(x), f2pow(XI, (P - 1) // 3)), f2mul(f2conj(y), f2pow(XI, (P - 1) // 2)))


def precompute_lines(Q):
    """Returns list of steps; each step is ('dbl', lam, mu) or ('add', lam, mu, digit) in loop order.
    The line through T with slope lam is 1 + (-lam * xP/yP) w + (mu / yP) w^3 with mu = lam*xT - yT."""
    steps = []
    T = Q
    negQ = (Q[0], f2neg(Q[1]))
    for d in LOOP_NAF[1:]:
        lam, T2 = g2_add_affine(T, T)
        steps.append(("dbl", lam, f2sub(f2mul(lam, T[0]), T[1])))
        T = T2
        if d != 0:
            A = Q if d == 1 else negQ
            lam, T2 = g2_add_affine(T, A)
            steps.append(("add", lam, f2sub(f2mul(lam, T[0]), T[1]), d))
            T = T2
    Q1 = g2_frob(Q)
    Q2 = g2_frob(Q1)
    nQ2 = (Q2[0], f2neg(Q2[1]))
    lam, T2 = g2_add_affine(T, Q1)
    steps.append(("fin", lam, f2sub(f2mul(lam, T[0]), T[1])))
    T = T2
    if T[0] == nQ2[0]:
        steps.append(("vertical",))
    else:
        lam, T2 = g2_add_affine(T, nQ2)
        steps.append(("fin", lam, f2sub(f2mul(lam, T[0]), T[1])))
    return steps


def line_eval(lam, mu, xp_over_yp, inv_yp):
    l = [F2ZERO] * 6
    l[0] = F2ONE
    l[1] = f2neg((lam[0] * xp_over_yp % P, lam[1] * xp_over_yp % P))
    l[3] = (mu[0] * inv_yp % P, mu[1] * inv_yp % P)
    return l


def miller_loop_multi(pairs, c_inv=None, c=None):
    """pairs: list of (P_affine_ints, steps). Optional residue witness merge."""
    evals = []
    for (px, py), steps in pairs:
        inv_yp = pow(py, -1, P)
        evals.append((px * inv_yp % P, inv_yp, steps))
    nsteps = len(pairs[0][1])
    f = f12one() if c_inv is None else c_inv
    idx = 0
    for d in LOOP_NAF[1:]:
        f = f12mul(f, f)
        for xo, iy, steps in evals:
            s = steps[idx]
            assert s[0] == "dbl"
            f = f12mul(f, line_eval(s[1], s[2], xo, iy))
        idx += 1
        if d != 0:
            for xo, iy, steps in evals:
                s = steps[idx]
                assert s[0] == "add"
                f = f12mul(f, line_eval(s[1], s[2], xo, iy))
            if c_inv is not None:
                f = f12mul(f, c_inv if d == 1 else c)
            idx += 1
    while idx < nsteps:
        for xo, iy, steps in evals:
            s = steps[idx]
            if s[0] == "fin":
                f = f12mul(f, line_eval(s[1], s[2], xo, iy))
        idx += 1
    return f


H_EXP = (P**12 - 1) // R_ORDER


def final_exp(f):
    return f12pow(f, H_EXP)


ROOT27 = f12pow([F2ZERO, F2ONE, F2ZERO, F2ZERO, F2ZERO, F2ZERO], (P**12 - 1) // 27)
EXP1 = (P**12 - 1) // 3
LAMBDA = LOOP + P - P**2 + P**3
assert LAMBDA % R_ORDER == 0
M = LAMBDA // (3 * R_ORDER)
R_INV = pow(R_ORDER, -1, H_EXP)
M_INV = pow(M, -1, P**12 - 1)
ORDER = P**12 - 1
N3 = 0
S_ODD = ORDER
while S_ODD % 3 == 0:
    S_ODD //= 3
    N3 += 1
assert (S_ODD + 1) % 3 == 0
EXP2 = (S_ODD + 1) // 3


def residue_witness(f):
    if f12eq(f12pow(f, EXP1), f12one()):
        s_idx, w = 0, f
    elif f12eq(f12pow(f12mul(f, ROOT27), EXP1), f12one()):
        s_idx, w = 1, f12mul(f, ROOT27)
    else:
        s_idx, w = 2, f12mul(f12mul(f, ROOT27), ROOT27)
    w = f12pow(w, R_INV)
    w = f12pow(w, M_INV)
    w_inv = f12inv(w)
    x = f12pow(w, EXP2)

    def order3(x):
        x3 = f12mul(f12mul(f12mul(x, x), x), w_inv)
        t = 0
        while not f12eq(x3, f12one()):
            t += 1
            x3 = f12pow(x3, 3)
        return t

    t = order3(x)
    while t != 0:
        x = f12mul(x, f12pow(ROOT27, EXP2))
        t = order3(x)
    return x, s_idx


def s_value(s_idx):
    return [f12one(), ROOT27, f12mul(ROOT27, ROOT27)][s_idx]


def residue_check(pairs, c, s_idx):
    c_inv = f12inv(c)
    acc = miller_loop_multi(pairs, c_inv=c_inv, c=c)
    lhs = f12mul(f12mul(acc, s_value(s_idx)), f12frob(c, 2))
    rhs = f12mul(f12frob(c, 1), f12frob(c, 3))
    return f12eq(lhs, rhs)


def q_affine(Q):
    x, y = normalize(Q)
    return ((int(x.coeffs[0]), int(x.coeffs[1])), (int(y.coeffs[0]), int(y.coeffs[1])))


def p_affine(Pt):
    x, y = normalize(Pt)
    return int(x), int(y)


G2_AFF = q_affine(G2)
PK = parse_pk(EVMNET_PK)
PK_AFF = q_affine(PK)
STEPS_G2 = precompute_lines(G2_AFF)
STEPS_PK = precompute_lines(PK_AFF)


def drand_pairs(round_number, sig_hex):
    sx, sy = parse_sig(sig_hex)
    hx, hy = hash_round(round_number)
    return [((sx, (-sy) % P), STEPS_G2), ((hx, hy), STEPS_PK)]


def self_test():
    print("naf len", len(LOOP_NAF), "nonzero", sum(1 for d in LOOP_NAF if d), "steps", len(STEPS_G2), STEPS_G2[-1][0])
    a = random.randrange(1, R_ORDER)
    Pa = multiply(G1, a)
    Qb = multiply(G2, 7)
    steps = precompute_lines(q_affine(Qb))
    f = miller_loop_multi([(p_affine(Pa), steps)])
    assert f12eq(final_exp(f), from_pyecc(pairing(Qb, Pa))), "ML mismatch vs py_ecc"
    print("single pairing matches py_ecc")
    a = f12frob(f, 1)
    assert f12eq(a, f12pow(f, P)), "frob1"
    assert f12eq(f12frob(f, 2), f12pow(f, P * P)), "frob2"
    print("frobenius ok")


def drand_test(n):
    sig = fetch_round(n)
    pairs = drand_pairs(n, sig)
    f = miller_loop_multi(pairs)
    assert f12eq(final_exp(f), f12one()), "valid sig must give 1"
    c, s_idx = residue_witness(f)
    assert residue_check(pairs, c, s_idx), "residue check must pass"
    bad = drand_pairs(n + 1, sig)
    fb = miller_loop_multi(bad)
    assert not f12eq(final_exp(fb), f12one())
    for sidx in range(3):
        assert not residue_check(bad, c, sidx)
    print("round", n, "valid; residue s =", s_idx)
    return c, s_idx


if __name__ == "__main__":
    self_test()
    for n in [int(a) for a in sys.argv[1:]] or [1000]:
        drand_test(n)
