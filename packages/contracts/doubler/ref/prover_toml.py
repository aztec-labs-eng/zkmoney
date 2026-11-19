import sys

from drand_ref import P, fetch_round, parse_sig
from pairing_model import drand_pairs, f12inv, miller_loop_multi, residue_witness

MASK = (1 << 120) - 1


def limbs(x):
    x %= P
    return [x & MASK, (x >> 120) & MASK, x >> 240]


def toml_limbs(x):
    return "[" + ", ".join(f'"0x{v:x}"' for v in limbs(x)) + "]"


def toml_fp12(a):
    return "[" + ", ".join("[" + toml_limbs(c[0]) + ", " + toml_limbs(c[1]) + "]" for c in a) + "]"


def witness(n):
    sig = fetch_round(n)
    sx, sy = parse_sig(sig)
    c, s_idx = residue_witness(miller_loop_multi(drand_pairs(n, sig)))
    return sx, sy, c, f12inv(c), s_idx


if __name__ == "__main__":
    n = int(sys.argv[1])
    sx, sy, c, ci, s = witness(n)
    print(f'round = "{n}"')
    print(f"sig_x = {toml_limbs(sx)}")
    print(f"sig_y = {toml_limbs(sy)}")
    print(f"c = {toml_fp12(c)}")
    print(f"c_inv = {toml_fp12(ci)}")
    print(f's_idx = "{s}"')
