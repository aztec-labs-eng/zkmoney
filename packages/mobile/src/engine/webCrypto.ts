// WebCrypto's subtle API for Hermes, which has none, on noble. It covers what the engine's code
// calls: HPKE to Oxide's enclave, Oxide's passkey check and the passkey backup envelope. That is
// P-256 ECDH and ECDSA, HMAC and HKDF over SHA-256, and AES-GCM. Anything else throws.
import { gcm } from "@noble/ciphers/aes"
import { p256 } from "@noble/curves/nist"
import { hkdf } from "@noble/hashes/hkdf"
import { hmac } from "@noble/hashes/hmac"
import { sha256 } from "@noble/hashes/sha2"

type Params = { name: string; [field: string]: unknown }
type Algorithm = string | Params
type Jwk = { kty?: string; crv?: string; x?: string; y?: string; d?: string }
interface Key {
  type: "public" | "private" | "secret"
  algorithm: Params
  extractable: boolean
  usages: KeyUsage[]
}

// The P-256 PKCS#8 header HPKE puts before a bare private scalar.
const PKCS8_P256 = Uint8Array.from([
  48, 65, 2, 1, 0, 48, 19, 6, 7, 42, 134, 72, 206, 61, 2, 1, 6, 8, 42, 134, 72, 206, 61, 3, 1, 7, 4,
  39, 48, 37, 2, 1, 1, 4, 32,
])
const material = new WeakMap<Key, Uint8Array>()

const unsupported = (what: string): never => {
  throw Object.assign(new Error(`crypto.subtle: ${what} is unsupported`), {
    name: "NotSupportedError",
  })
}
const paramsOf = (a: Algorithm): Params => (typeof a === "string" ? { name: a } : a)
const nameOf = (a: Algorithm) => paramsOf(a).name.toUpperCase()
const bytes = (data: unknown): Uint8Array => {
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  return unsupported("data that is not bytes")
}
const out = (b: Uint8Array): ArrayBuffer => b.slice().buffer
const sha256Only = (hash: unknown) => {
  const name = typeof hash === "string" ? hash : (hash as Params | undefined)?.name
  if (name?.toUpperCase() !== "SHA-256") unsupported(`hash ${JSON.stringify(hash)}`)
}
const p256Only = (params: Params) => {
  if (params.namedCurve !== "P-256") unsupported(`curve ${String(params.namedCurve)}`)
}
const b64url = {
  encode: (b: Uint8Array) =>
    Buffer.from(b).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""),
  decode: (s: string) =>
    new Uint8Array(Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64")),
}
const equal = (a: Uint8Array, b: Uint8Array) => {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!
  return diff === 0
}

const key = (k: Key, data: Uint8Array): CryptoKey => {
  material.set(k, data)
  return k as unknown as CryptoKey
}
const materialOf = (k: unknown, type: Key["type"], name: string): Uint8Array => {
  const own = k as Key
  const data = material.get(own)
  if (!data || own.type !== type || own.algorithm.name.toUpperCase() !== name)
    throw new Error(`crypto.subtle: expected a ${name} ${type} key`)
  return data
}
const publicPoint = (raw: Uint8Array) => {
  p256.ProjectivePoint.fromHex(raw).assertValidity()
  return raw
}
const ecKey = (
  params: Params,
  type: "public" | "private",
  data: Uint8Array,
  extractable: boolean,
  usages: KeyUsage[],
) => key({ type, algorithm: { name: params.name, namedCurve: "P-256" }, extractable, usages }, data)

async function importKey(
  format: KeyFormat,
  keyData: unknown,
  algorithm: Algorithm,
  extractable: boolean,
  usages: KeyUsage[],
): Promise<CryptoKey> {
  const params = paramsOf(algorithm)
  const name = nameOf(algorithm)
  if (name === "HMAC" || name === "HKDF" || name === "AES-GCM") {
    if (format !== "raw") unsupported(`${format} ${name} keys`)
    const raw = bytes(keyData).slice()
    if (name === "HMAC") sha256Only(params.hash)
    if (name === "AES-GCM" && ![16, 24, 32].includes(raw.length))
      unsupported(`AES key length ${raw.length}`)
    const algo =
      name === "HMAC"
        ? { name: "HMAC", hash: { name: "SHA-256" }, length: raw.length * 8 }
        : { name: params.name }
    return key({ type: "secret", algorithm: algo, extractable, usages }, raw)
  }
  if (name !== "ECDH" && name !== "ECDSA") return unsupported(`algorithm ${name}`)
  p256Only(params)
  if (format === "raw")
    return ecKey(params, "public", publicPoint(bytes(keyData).slice()), extractable, usages)
  if (format === "pkcs8") {
    const der = bytes(keyData)
    if (
      der.length !== PKCS8_P256.length + 32 ||
      !equal(der.subarray(0, PKCS8_P256.length), PKCS8_P256)
    )
      unsupported("this PKCS#8 layout")
    const d = der.slice(PKCS8_P256.length)
    if (!p256.utils.isValidPrivateKey(d))
      throw new Error("crypto.subtle: invalid P-256 private key")
    return ecKey(params, "private", d, extractable, usages)
  }
  if (format === "jwk") {
    const jwk = keyData as Jwk
    if (jwk.kty !== "EC" || jwk.crv !== "P-256" || !jwk.x || !jwk.y) return unsupported("this JWK")
    const point = publicPoint(
      Uint8Array.from([4, ...b64url.decode(jwk.x), ...b64url.decode(jwk.y)]),
    )
    if (jwk.d === undefined) return ecKey(params, "public", point, extractable, usages)
    const d = b64url.decode(jwk.d)
    if (!equal(p256.getPublicKey(d, false), point))
      throw new Error("crypto.subtle: the JWK's d does not match its x and y")
    return ecKey(params, "private", d, extractable, usages)
  }
  return unsupported(`${format} keys`)
}

async function exportKey(format: KeyFormat, k: CryptoKey): Promise<ArrayBuffer | JsonWebKey> {
  const own = k as unknown as Key
  if (!own.extractable) throw new Error("crypto.subtle: the key is not extractable")
  const data = material.get(own)!
  if (format === "raw" && own.type !== "private") return out(data)
  if (format === "jwk" && own.type !== "secret") {
    const point = own.type === "private" ? p256.getPublicKey(data, false) : data
    return {
      kty: "EC",
      crv: "P-256",
      x: b64url.encode(point.subarray(1, 33)),
      y: b64url.encode(point.subarray(33)),
      ...(own.type === "private" && { d: b64url.encode(data) }),
      ext: true,
      key_ops: own.usages,
    }
  }
  return unsupported(`${format} export of ${own.type} keys`)
}

async function generateKey(
  algorithm: Algorithm,
  extractable: boolean,
  usages: KeyUsage[],
): Promise<CryptoKeyPair> {
  const params = paramsOf(algorithm)
  const name = nameOf(algorithm)
  if (name !== "ECDH" && name !== "ECDSA") return unsupported(`generating ${name} keys`)
  p256Only(params)
  const d = p256.utils.randomPrivateKey()
  return {
    privateKey: ecKey(
      params,
      "private",
      d,
      extractable,
      usages.filter((u) => u !== "verify"),
    ),
    publicKey: ecKey(
      params,
      "public",
      p256.getPublicKey(d, false),
      true,
      usages.filter((u) => u === "verify"),
    ),
  }
}

async function deriveBits(
  algorithm: Algorithm,
  base: CryptoKey,
  length?: number | null,
): Promise<ArrayBuffer> {
  const params = paramsOf(algorithm)
  const name = nameOf(algorithm)
  if (length != null && length % 8 !== 0) unsupported(`a length of ${length} bits`)
  if (name === "ECDH") {
    const d = materialOf(base, "private", "ECDH")
    const peer = materialOf(params.public, "public", "ECDH")
    if (length != null && length > 256) unsupported(`${length} ECDH bits`)
    const x = p256.getSharedSecret(d, peer, true).slice(1)
    return out(length == null ? x : x.subarray(0, length / 8))
  }
  if (name === "HKDF") {
    sha256Only(params.hash)
    if (length == null) return unsupported("HKDF without a length")
    const ikm = materialOf(base, "secret", "HKDF")
    return out(hkdf(sha256, ikm, bytes(params.salt), bytes(params.info), length / 8))
  }
  return unsupported(`deriving bits with ${name}`)
}

async function sign(algorithm: Algorithm, k: CryptoKey, data: BufferSource): Promise<ArrayBuffer> {
  const name = nameOf(algorithm)
  if (name === "HMAC") return out(hmac(sha256, materialOf(k, "secret", "HMAC"), bytes(data)))
  if (name === "ECDSA") {
    sha256Only(paramsOf(algorithm).hash)
    const d = materialOf(k, "private", "ECDSA")
    return out(p256.sign(sha256(bytes(data)), d).toCompactRawBytes())
  }
  return unsupported(`signing with ${name}`)
}

async function verify(
  algorithm: Algorithm,
  k: CryptoKey,
  signature: BufferSource,
  data: BufferSource,
): Promise<boolean> {
  const name = nameOf(algorithm)
  const sig = bytes(signature)
  if (name === "HMAC") return equal(hmac(sha256, materialOf(k, "secret", "HMAC"), bytes(data)), sig)
  if (name === "ECDSA") {
    sha256Only(paramsOf(algorithm).hash)
    const point = materialOf(k, "public", "ECDSA")
    if (sig.length !== 64) return false
    try {
      // WebCrypto accepts high-S signatures, which authenticators may produce.
      return p256.verify(sig, sha256(bytes(data)), point, { lowS: false, format: "compact" })
    } catch {
      return false
    }
  }
  return unsupported(`verifying with ${name}`)
}

function aesGcm(algorithm: Algorithm, k: CryptoKey) {
  const params = paramsOf(algorithm)
  if (nameOf(algorithm) !== "AES-GCM") unsupported(`cipher ${params.name}`)
  if (params.tagLength !== undefined && params.tagLength !== 128)
    unsupported(`a ${String(params.tagLength)}-bit tag`)
  const aad = params.additionalData === undefined ? undefined : bytes(params.additionalData)
  return gcm(materialOf(k, "secret", "AES-GCM"), bytes(params.iv), aad)
}

/** A SubtleCrypto whose SHA-256 digest is `nativeSha256`, the foundation's native one. */
export function createSubtle(nativeSha256: (data: Uint8Array) => Uint8Array): SubtleCrypto {
  return {
    async digest(algorithm: Algorithm, data: BufferSource) {
      sha256Only(algorithm)
      return out(nativeSha256(bytes(data)))
    },
    importKey,
    exportKey,
    generateKey,
    deriveBits,
    sign,
    verify,
    async encrypt(algorithm: Algorithm, k: CryptoKey, data: BufferSource) {
      return out(aesGcm(algorithm, k).encrypt(bytes(data)))
    },
    async decrypt(algorithm: Algorithm, k: CryptoKey, data: BufferSource) {
      return out(aesGcm(algorithm, k).decrypt(bytes(data)))
    },
  } as unknown as SubtleCrypto
}
