import json
import sys
import urllib.request

from Crypto.Hash import keccak
from py_ecc.optimized_bn128 import FQ, FQ2, FQ12, G2, add, multiply, is_on_curve, b, b2, pairing, normalize

P = 21888242871839275222246405745257275088696311157297823662689037894645226208583
R = 2**256
DST = b"BLS_SIG_BN254G1_XMD:KECCAK-256_SVDW_RO_NUL_"
EVMNET_PK = "07e1d1d335df83fa98462005690372c643340060d205306a9aa8106b6bd0b3820557ec32c2ad488e4d4f6008f89a346f18492092ccc0d594610de2732c8b808f0095685ae3a85ba243747b1b2f426049010f6b73a0cf1d389351d5aaaa1047f6297d3a4f9749b33eb2d904c9d9ebf17224150ddd7abd7567a9bec6c74480ee0b"


def mont_decode(limbs):
    v = sum(l << (64 * i) for i, l in enumerate(limbs))
    return v * pow(R, -1, P) % P


C1 = mont_decode([0x115482203dbf392d, 0x926242126eaa626a, 0xe16a48076063c052, 0x07c5909386eddc93])
C2 = mont_decode([0xb461a4448976f7d5, 0xc6843fb439555fa7, 0x28f0d12384840918, 0x112ceb58a394e07d])
C3 = mont_decode([0x7c8487078735ab72, 0x51da7e0048bfb8d4, 0x945cfd183cbd7bf4, 0x0b70b1ec48ae62c6])
C4 = mont_decode([0xa79a2bdca0800831, 0x19fd7617e49815a1, 0xbb8d0c885550c7b1, 0x05c4aeb6ec7e0f48])


def keccak256(data):
    h = keccak.new(digest_bits=256)
    h.update(data)
    return h.digest()


def expand_message_xmd(msg, dst, out_len):
    b0 = keccak256(bytes(136) + msg + out_len.to_bytes(2, "big") + b"\x00" + dst + bytes([len(dst)]))
    bi = keccak256(b0 + b"\x01" + dst + bytes([len(dst)]))
    out = bi
    i = 1
    while len(out) < out_len:
        i += 1
        bi = keccak256(bytes(x ^ y for x, y in zip(b0, bi)) + bytes([i]) + dst + bytes([len(dst)]))
        out += bi
    return out[:out_len]


def legendre(x):
    l = pow(x, (P - 1) // 2, P)
    return 0 if l == 0 else (1 if l == 1 else -1)


def sqrt(x):
    y = pow(x, (P + 1) // 4, P)
    assert y * y % P == x
    return y


def g(x):
    return (x * x * x + 3) % P


def map_to_point(u):
    tv1 = u * u * C1 % P
    tv2 = (1 + tv1) % P
    tv1 = (1 - tv1) % P
    tv3 = pow(tv1 * tv2 % P, -1, P)
    tv5 = u * tv1 * tv3 * C3 % P
    x1 = (C2 - tv5) % P
    x2 = (C2 + tv5) % P
    tv7 = tv2 * tv2 % P
    tv8 = tv7 * tv3 % P
    x3 = (1 + C4 * tv8 * tv8) % P
    if legendre(g(x1)) == 1:
        x = x1
    elif legendre(g(x2)) == 1:
        x = x2
    else:
        x = x3
    y = sqrt(g(x))
    if (u & 1) != (y & 1):
        y = P - y
    return x, y


def hash_round(round_number):
    msg = keccak256(round_number.to_bytes(8, "big"))
    uniform = expand_message_xmd(msg, DST, 96)
    u0 = int.from_bytes(uniform[:48], "big") % P
    u1 = int.from_bytes(uniform[48:], "big") % P
    p0 = map_to_point(u0)
    p1 = map_to_point(u1)
    s = add((FQ(p0[0]), FQ(p0[1]), FQ(1)), (FQ(p1[0]), FQ(p1[1]), FQ(1)))
    x, y = normalize(s)
    return int(x), int(y)


def parse_pk(hexstr):
    w = [int(hexstr[i:i + 64], 16) for i in range(0, 256, 64)]
    return (FQ2([w[1], w[0]]), FQ2([w[3], w[2]]), FQ2.one())


def parse_sig(hexstr):
    return int(hexstr[:64], 16), int(hexstr[64:], 16)


def verify(round_number, sig_hex):
    pk = parse_pk(EVMNET_PK)
    hx, hy = hash_round(round_number)
    sx, sy = parse_sig(sig_hex)
    hpt = (FQ(hx), FQ(hy), FQ(1))
    spt = (FQ(sx), FQ(sy), FQ(1))
    assert is_on_curve(spt, b)
    assert is_on_curve(pk, b2)
    return pairing(G2, spt) == pairing(pk, hpt)


def fetch_round(n):
    req = urllib.request.Request(f"https://api.drand.sh/v2/beacons/evmnet/rounds/{n}", headers={"User-Agent": "doubler"})
    with urllib.request.urlopen(req) as r:
        return json.loads(r.read())["signature"]


if __name__ == "__main__":
    for n in [int(a) for a in sys.argv[1:]] or [1000]:
        s = fetch_round(n)
        print(n, verify(n, s), verify(n + 1, s))
