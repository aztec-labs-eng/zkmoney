// Mobile-side shim for `@hpke/core`.
//
// oxide-lib's `encryption.ts` builds its HPKE suite as:
//
//   import { CipherSuite, DhkemX25519HkdfSha256, HkdfSha256 } from '@hpke/core';
//   new CipherSuite({
//     kem: new DhkemX25519HkdfSha256(),
//     kdf: new HkdfSha256(),
//     aead: new Chacha20Poly1305(),
//   })
//
// `@hpke/core`'s built-in `DhkemX25519HkdfSha256` implements X25519 via
// WebCrypto's `SubtleCrypto` ("X25519" algorithm + `deriveBits`). Hermes /
// React Native have no native SubtleCrypto, and the only RN-side polyfill
// available today (`react-native-quick-crypto`) does NOT implement the X25519
// branch of `importKey` / `deriveBits` (the X25519 cases are commented out in
// its `subtle.js`). Loading `@hpke/core` directly therefore explodes on first
// `RemoteTeeSigner` RPC with "Cannot read property 'importKey' of undefined".
//
// `@hpke/dhkem-x25519` ships a pure-JS variant of the same class, implemented
// with `@noble/curves` (the noble code is inlined into the package — no
// runtime dep on `@noble/curves` itself). Constructor is the same zero-arg
// shape, so the swap is invisible to oxide-lib.
//
// The Metro resolver aliases `@hpke/core` to this file. The resolver also
// detects `parentPath === <this file>` and skips the alias on reentry so the
// `require('@hpke/core')` below resolves to the real package, not back to
// this shim. See `metroResolvers/index.js` for the aliasing logic.
//
// Everything else — `CipherSuite`, `HkdfSha256`, `OpenError`, `SealError`,
// the named constants — comes straight from upstream `@hpke/core`. The
// HMAC-based `HkdfSha256.extract` / `.expand` path works on Hermes because
// react-native-quick-crypto's `subtle.importKey('raw', …, 'HMAC', …)` +
// `subtle.sign('HMAC', …)` are implemented. The ChaCha20-Poly1305 AEAD is
// already pure-JS in `@hpke/chacha20poly1305` (noble-ciphers inlined).
const realHpkeCore = require("@hpke/core")
const dhkemX25519 = require("@hpke/dhkem-x25519")
const { hmac, sha256 } = require("@hpke/common")

// Replace `extract` / `expand` / `extractAndExpand` on `HkdfSha256` with
// pure-JS HMAC-SHA256 implementations so HPKE never touches WebCrypto subtle
// for the KDF path on Hermes.
//
// The three native subtle operations the upstream HkdfNative path would need:
//
//   - `subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, …)` —
//     react-native-quick-crypto implements this branch, BUT
//   - `subtle.sign('HMAC', cryptoKey, data)` — RNQC's `subtle.sign` has the
//     `case 'HMAC'` commented out (only ECDSA is on the sign path); call
//     throws `Unrecognized algorithm name for 'sign'`.
//   - `subtle.deriveBits({ name: 'HKDF', … })` — also commented out, hence
//     extractAndExpand fails earlier too.
//
// `@hpke/common` re-exports `hmac` and `sha256` from inlined noble-hashes
// (pure-JS, no WebCrypto). HKDF (RFC-5869) is just iterated HMAC, so we can
// reimplement the three KDF entry points directly on top of `hmac(sha256, …)`.
// The two HkdfSha256 classes touched here:
//
//   - `realHpkeCore.HkdfSha256` — empty subclass of `HkdfSha256Native`,
//     used by oxide-lib's CipherSuite as `kdf` (HPKE key schedule:
//     labeledExtract / labeledExpand).
//   - `dhkemX25519.HkdfSha256` — `HkdfSha256Native` subclass with its own
//     `extract` override (partial pure-JS path); used internally by
//     `DhkemX25519HkdfSha256` for the KEM's shared-secret derivation
//     (`Dhkem._generateSharedSecret` → `extractAndExpand`).
//
// Patching both leaf prototypes covers every HkdfSha256 instance HPKE creates.
function toUint8(buf) {
  if (buf instanceof Uint8Array) return buf
  if (buf instanceof ArrayBuffer) return new Uint8Array(buf)
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
}

const pureExtract = async function (salt, ikm) {
  const saltU8 = salt.byteLength === 0 ? new Uint8Array(this.hashSize) : toUint8(salt)
  return hmac(sha256, saltU8, toUint8(ikm)).buffer
}

const pureExpand = async function (prk, info, len) {
  if (len > 255 * this.hashSize) {
    throw new Error("Entropy limit reached")
  }
  const prkU8 = toUint8(prk)
  const infoU8 = toUint8(info)
  const okm = new Uint8Array(len)
  let prev = new Uint8Array(0)
  let cur = 0
  for (let i = 1; cur < len; i++) {
    const tmp = new Uint8Array(prev.length + infoU8.length + 1)
    tmp.set(prev, 0)
    tmp.set(infoU8, prev.length)
    tmp[tmp.length - 1] = i
    prev = hmac(sha256, prkU8, tmp)
    const take = Math.min(prev.length, len - cur)
    okm.set(prev.subarray(0, take), cur)
    cur += take
  }
  return okm.buffer
}

const pureExtractAndExpand = async function (salt, ikm, info, len) {
  const prk = await this.extract(salt, ikm)
  return await this.expand(prk, info, len)
}

for (const cls of [realHpkeCore.HkdfSha256, dhkemX25519.HkdfSha256]) {
  if (cls && cls.prototype) {
    cls.prototype.extract = pureExtract
    cls.prototype.expand = pureExpand
    cls.prototype.extractAndExpand = pureExtractAndExpand
  }
}

module.exports = {
  ...realHpkeCore,
  DhkemX25519HkdfSha256: dhkemX25519.DhkemX25519HkdfSha256,
}
