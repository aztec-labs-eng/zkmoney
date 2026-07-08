// Pure-JS DHKEM(P-256, HKDF-SHA256) for the mobile HPKE shim (see hpke-core-mobile.js).
//
// oxide-lib's enclave HPKE suite uses DHKEM(P-256) + HKDF-SHA256 + AES-128-GCM.
// `@hpke/core`'s P-256 KEM derives the ECDH shared secret via WebCrypto
// `subtle.deriveBits({ name: 'ECDH' })`, which react-native-quick-crypto does not
// implement ("'subtle.deriveBits()' for ECDH is not implemented"). There is no
// pure-JS `@hpke/dhkem-p256` package, so we subclass `@hpke/common`'s base `Dhkem`
// with a `@noble/curves` P-256 primitives object — the same shape
// `@hpke/dhkem-x25519` uses for X25519. Only the curve ops are swapped; the base
// `Dhkem` runs the unchanged RFC 9180 encap/decap key schedule.
//
// Verified against RFC 9180 A.3 test vectors and round-tripped against the real
// `@hpke/core` (the enclave's implementation) before shipping.
const { Dhkem, KemId } = require("@hpke/common")
const { p256 } = require("@noble/curves/p256")

const EMPTY = new Uint8Array(0)
const LABEL_DKP_PRK = new Uint8Array([100, 107, 112, 95, 112, 114, 107]) // "dkp_prk"
const LABEL_CANDIDATE = new Uint8Array([99, 97, 110, 100, 105, 100, 97, 116, 101]) // "candidate"
const ORDER = p256.CURVE.n

function u8ToArrayBuffer(u8) {
  const b = new ArrayBuffer(u8.length)
  new Uint8Array(b).set(u8)
  return b
}

function bytesToBigInt(u8) {
  let v = 0n
  for (const b of u8) v = (v << 8n) | BigInt(b)
  return v
}

// Keys are opaque `{ type, bytes }` to the base Dhkem, which only shuttles them
// between these primitive methods, so a plain byte-holder repr is sufficient.
class NobleEcP256 {
  constructor(hkdf) {
    this._hkdf = hkdf
  }
  async serializePublicKey(key) {
    return u8ToArrayBuffer(key.bytes)
  }
  async deserializePublicKey(ab) {
    const b = new Uint8Array(ab)
    if (b.length !== 65 || b[0] !== 0x04) throw new Error("invalid P-256 public key")
    p256.ProjectivePoint.fromHex(b) // on-curve check
    return { type: "public", bytes: b }
  }
  async serializePrivateKey(key) {
    return u8ToArrayBuffer(key.bytes)
  }
  async deserializePrivateKey(ab) {
    return { type: "private", bytes: new Uint8Array(ab) }
  }
  async importKey(format, key, isPublic) {
    if (format !== "raw") throw new Error("only raw import supported")
    const ab = key instanceof ArrayBuffer ? key : u8ToArrayBuffer(new Uint8Array(key))
    return isPublic ? this.deserializePublicKey(ab) : this.deserializePrivateKey(ab)
  }
  async generateKeyPair() {
    const sk = p256.utils.randomPrivateKey()
    return {
      privateKey: { type: "private", bytes: sk },
      publicKey: { type: "public", bytes: p256.getPublicKey(sk, false) },
    }
  }
  async derivePublicKey(key) {
    return { type: "public", bytes: p256.getPublicKey(key.bytes, false) }
  }
  async deriveKeyPair(ikm) {
    const ikmU8 = ikm instanceof ArrayBuffer ? new Uint8Array(ikm) : ikm
    const dkpPrk = await this._hkdf.labeledExtract(EMPTY, LABEL_DKP_PRK, ikmU8)
    let skBytes
    for (let counter = 0; ; counter++) {
      if (counter > 255) throw new Error("failed to derive P-256 key pair")
      const bytes = new Uint8Array(
        await this._hkdf.labeledExpand(dkpPrk, LABEL_CANDIDATE, new Uint8Array([counter]), 32),
      )
      const v = bytesToBigInt(bytes)
      if (v !== 0n && v < ORDER) {
        skBytes = bytes
        break
      }
    }
    const privateKey = { type: "private", bytes: skBytes }
    return { privateKey, publicKey: await this.derivePublicKey(privateKey) }
  }
  async dh(sk, pk) {
    // ECDH shared secret is the x-coordinate: bytes 1..33 of the uncompressed point.
    const shared = p256.getSharedSecret(sk.bytes, pk.bytes, false)
    return u8ToArrayBuffer(shared.subarray(1, 33))
  }
}

// Factory so the shim injects its pure-JS-patched HkdfSha256: the KEM's own
// shared-secret derivation (Dhkem._generateSharedSecret) must also avoid
// WebCrypto HMAC on Hermes.
function createDhkemP256HkdfSha256(HkdfSha256) {
  return class DhkemP256HkdfSha256 extends Dhkem {
    constructor() {
      const kdf = new HkdfSha256()
      super(KemId.DhkemP256HkdfSha256, new NobleEcP256(kdf), kdf)
      this.id = KemId.DhkemP256HkdfSha256
      this.secretSize = 32
      this.encSize = 65
      this.publicKeySize = 65
      this.privateKeySize = 32
    }
  }
}

module.exports = { createDhkemP256HkdfSha256, NobleEcP256 }
