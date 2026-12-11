"""Checks the secp256k1 parts of card-vectors.json with an independent library (python `cryptography`).

Run: python3 -I verifyVectorsWithPython.py
It checks that the recovery public key and the signature public key match their secret keys, that the signature
verifies over the 32 big-endian message bytes (no extra hashing), and that s is low.
"""
import json
import pathlib

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec, utils

N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141
v = json.loads((pathlib.Path(__file__).parent / "card-vectors.json").read_text())


def public_hex(secret: int) -> str:
    nums = ec.derive_private_key(secret, ec.SECP256K1()).public_key().public_numbers()
    return "0x" + nums.x.to_bytes(32, "big").hex() + nums.y.to_bytes(32, "big").hex()


assert public_hex(int(v["recovery"]["secretKey"], 16)) == v["recovery"]["publicKey"], "recovery public key"

sig = v["signature"]
assert public_hex(int(sig["secretKey"])) == sig["publicKey"], "signature public key"
r = (int(sig["r_hi"]) << 128) | int(sig["r_lo"])
s = (int(sig["s_hi"]) << 128) | int(sig["s_lo"])
assert s <= N // 2, "s must be low"
raw = bytes.fromhex(sig["publicKey"][2:])
key = ec.EllipticCurvePublicNumbers(
    int.from_bytes(raw[:32], "big"), int.from_bytes(raw[32:], "big"), ec.SECP256K1()
).public_key()
message = int(sig["message"], 16).to_bytes(32, "big")
key.verify(utils.encode_dss_signature(r, s), message, ec.ECDSA(utils.Prehashed(hashes.SHA256())))
print("python check passed")
