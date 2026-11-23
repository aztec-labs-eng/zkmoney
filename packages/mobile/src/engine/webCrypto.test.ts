import assert from "node:assert/strict"
import { createHash, webcrypto } from "node:crypto"
import { test } from "node:test"
import { createSubtle } from "./webCrypto.ts"

const node = webcrypto.subtle as SubtleCrypto
const shim = createSubtle((d) => new Uint8Array(createHash("sha256").update(d).digest()))
const rand = (n: number) => webcrypto.getRandomValues(new Uint8Array(n))
const u8 = (b: ArrayBuffer) => new Uint8Array(b)
const ecdh = { name: "ECDH", namedCurve: "P-256" }
const ecdsa = { name: "ECDSA", namedCurve: "P-256" }
const sha256 = { name: "ECDSA", hash: "SHA-256" }
// HPKE's P-256 PKCS#8 header, before the bare private scalar.
const PKCS8_P256 = [
  48, 65, 2, 1, 0, 48, 19, 6, 7, 42, 134, 72, 206, 61, 2, 1, 6, 8, 42, 134, 72, 206, 61, 3, 1, 7, 4,
  39, 48, 37, 2, 1, 1, 4, 32,
]

test("HMAC and HKDF match WebCrypto", async () => {
  const raw = rand(32)
  const data = rand(50)
  const hmac = { name: "HMAC", hash: "SHA-256" }
  const mac = await shim.sign("HMAC", await shim.importKey("raw", raw, hmac, false, ["sign"]), data)
  const want = await node.sign(
    "HMAC",
    await node.importKey("raw", raw, hmac, false, ["sign"]),
    data,
  )
  assert.deepEqual(u8(mac), u8(want))
  const params = { name: "HKDF", hash: "SHA-256", salt: rand(16), info: rand(8) }
  const ikm = rand(32)
  const ours = await shim.deriveBits(
    params,
    await shim.importKey("raw", ikm, "HKDF", false, ["deriveBits"]),
    336,
  )
  const theirs = await node.deriveBits(
    params,
    await node.importKey("raw", ikm, "HKDF", false, ["deriveBits"]),
    336,
  )
  assert.deepEqual(u8(ours), u8(theirs))
})

test("AES-GCM output opens in WebCrypto, and a changed byte fails", async () => {
  const raw = rand(16)
  const params = { name: "AES-GCM", iv: rand(12), additionalData: rand(9) }
  const plaintext = rand(64)
  const ct = u8(
    await shim.encrypt(
      params,
      await shim.importKey("raw", raw, "AES-GCM", false, ["encrypt"]),
      plaintext,
    ),
  )
  const nodeKey = await node.importKey("raw", raw, "AES-GCM", false, ["decrypt"])
  assert.deepEqual(u8(await node.decrypt(params, nodeKey, ct)), plaintext)
  ct[0]! ^= 1
  const shimKey = await shim.importKey("raw", raw, "AES-GCM", false, ["decrypt"])
  await assert.rejects(shim.decrypt(params, shimKey, ct))
})

test("ECDH agrees with WebCrypto through raw, JWK and HPKE's PKCS#8 keys", async () => {
  const ours = await shim.generateKey(ecdh, true, ["deriveBits"])
  const theirs = await node.generateKey(ecdh, true, ["deriveBits"])
  const ourPub = await shim.exportKey("raw", ours.publicKey)
  const theirPub = await shim.importKey(
    "raw",
    await node.exportKey("raw", theirs.publicKey),
    ecdh,
    true,
    [],
  )
  const secret = u8(await shim.deriveBits({ name: "ECDH", public: theirPub }, ours.privateKey, 256))
  const nodePub = await node.importKey("raw", ourPub, ecdh, true, [])
  assert.deepEqual(
    u8(await node.deriveBits({ name: "ECDH", public: nodePub }, theirs.privateKey, 256)),
    secret,
  )

  const jwk = await shim.exportKey("jwk", ours.privateKey)
  const fromJwk = await node.importKey("jwk", jwk, ecdh, true, ["deriveBits"])
  assert.deepEqual(
    u8(await node.deriveBits({ name: "ECDH", public: theirs.publicKey }, fromJwk, 256)),
    secret,
  )

  const pkcs8 = Uint8Array.from([...PKCS8_P256, ...Buffer.from(jwk.d!, "base64url")])
  const fromPkcs8 = await shim.importKey("pkcs8", pkcs8, ecdh, true, ["deriveBits"])
  assert.deepEqual(
    u8(await shim.deriveBits({ name: "ECDH", public: theirPub }, fromPkcs8, 256)),
    secret,
  )
})

test("ECDSA verifies WebCrypto's signatures, high-S ones too, and WebCrypto verifies its own", async () => {
  const pair = await node.generateKey(ecdsa, true, ["sign", "verify"])
  const pub = await shim.importKey(
    "raw",
    await node.exportKey("raw", pair.publicKey),
    ecdsa,
    false,
    ["verify"],
  )
  const data = rand(40)
  const sig = u8(await node.sign(sha256, pair.privateKey, data))
  assert.equal(await shim.verify(sha256, pub, sig, data), true)
  const n = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n
  const s = BigInt(`0x${Buffer.from(sig.subarray(32)).toString("hex")}`)
  const high = sig.slice()
  high.set(Buffer.from((n - s).toString(16).padStart(64, "0"), "hex"), 32)
  assert.equal(await shim.verify(sha256, pub, high, data), true)
  data[0]! ^= 1
  assert.equal(await shim.verify(sha256, pub, sig, data), false)

  const own = await shim.generateKey(ecdsa, true, ["sign", "verify"])
  const signed = await shim.sign(sha256, own.privateKey, data)
  const ownPub = await node.importKey(
    "raw",
    await shim.exportKey("raw", own.publicKey),
    ecdsa,
    true,
    ["verify"],
  )
  assert.equal(await node.verify(sha256, ownPub, signed, data), true)
})

test("other algorithms, hashes, formats and curves are refused", async () => {
  await assert.rejects(shim.digest("SHA-1", rand(4)), /unsupported/)
  const hmac512 = { name: "HMAC", hash: "SHA-512" }
  await assert.rejects(shim.importKey("raw", rand(32), hmac512, false, ["sign"]), /unsupported/)
  await assert.rejects(shim.importKey("spki", rand(91), ecdsa, false, ["verify"]), /unsupported/)
  const p384 = { name: "ECDH", namedCurve: "P-384" }
  await assert.rejects(shim.generateKey(p384, true, ["deriveBits"]), /unsupported/)
})
