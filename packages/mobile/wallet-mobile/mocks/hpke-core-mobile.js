// Mobile-side shim for `@hpke/core`, aliased in via `metroResolvers/index.js`.
//
// oxide-lib's `encryption.ts` builds its HPKE suite as:
//
//   import { CipherSuite, DhkemP256HkdfSha256, HkdfSha256, Aes128Gcm } from '@hpke/core';
//   new CipherSuite({
//     kem: new DhkemP256HkdfSha256(),
//     kdf: new HkdfSha256(),
//     aead: new Aes128Gcm(),
//   })
//
// Three of those four pieces need help on Hermes / React Native, whose only
// SubtleCrypto polyfill (`react-native-quick-crypto`) runs AES-GCM natively but
// stubs out the exotic branches HPKE otherwise relies on:
//
//   - KEM: `@hpke/core`'s `DhkemP256HkdfSha256` derives the ECDH shared secret
//     via `subtle.deriveBits({ name: 'ECDH' })`, which RNQC throws on
//     ("'subtle.deriveBits()' for ECDH is not implemented"). No pure-JS
//     `@hpke/dhkem-p256` package exists, so `./dhkem-p256-noble` subclasses
//     `@hpke/common`'s base `Dhkem` with `@noble/curves` P-256 primitives and we
//     export it in place of the WebCrypto one. The legacy `DhkemX25519HkdfSha256`
//     is likewise swapped for `@hpke/dhkem-x25519`'s pure-JS variant (kept for
//     any X25519 caller); both swaps are invisible zero-arg constructors.
//   - KDF: `HkdfSha256.extract/.expand/.extractAndExpand` would call
//     `subtle.sign('HMAC')` / `subtle.deriveBits({ name: 'HKDF' })`, both stubbed
//     in RNQC. We repatch those three methods with pure-JS HMAC-SHA256 (RFC-5869)
//     on top of `@hpke/common`'s inlined noble-hashes. This covers both the
//     suite's `kdf` and each KEM's internal shared-secret derivation.
//   - AEAD: `Aes128Gcm` uses `subtle.encrypt/decrypt({ name: 'AES-GCM' })`, which
//     RNQC implements natively — no shim needed.
//
// The resolver detects `parentPath === <this file>` and skips the alias on
// reentry so the `require('@hpke/core')` below resolves to the real package, not
// back to this shim. `CipherSuite`, `Aes128Gcm`, `OpenError`, `SealError`, and
// the named constants pass straight through from upstream.
const realHpkeCore = require("@hpke/core")
const dhkemX25519 = require("@hpke/dhkem-x25519")
const { hmac, sha256 } = require("@hpke/common")
const { createDhkemP256HkdfSha256 } = require("./dhkem-p256-noble")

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
  // Built here (not in the module) so the KEM captures the pure-JS-patched
  // HkdfSha256 above rather than the WebCrypto one.
  DhkemP256HkdfSha256: createDhkemP256HkdfSha256(realHpkeCore.HkdfSha256),
}
