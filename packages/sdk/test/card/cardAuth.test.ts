import { readFileSync } from "node:fs"
import { secp256k1 } from "@noble/curves/secp256k1"
import { sha256 } from "@noble/hashes/sha2"
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils"
import { describe, expect, it } from "vitest"
import { authKeyHash, requestDigest, signCardRequest } from "../../src/card/cardAuth.js"

// vectors.json comes from the zkmoney-card repo, computed with Python's hashlib, independent of
// this code. The same file backs that repo's own test of its verifier.
const vectors = JSON.parse(readFileSync(new URL("./vectors.json", import.meta.url), "utf8"))
const priv = hexToBytes(vectors.authKey.privateKey.slice(2).padStart(64, "0"))

describe("card request signing against the shared vectors", () => {
  it("hashes the public key to the account ID the vector gives", () => {
    expect(vectors.authKey.publicKey).toBe(bytesToHex(secp256k1.getPublicKey(priv, false)))
    expect(authKeyHash(vectors.authKey.publicKey)).toBe(vectors.authKey.authKeyHash)
  })

  it("makes the request digest the vector gives", () => {
    const r = vectors.request
    expect(bytesToHex(requestDigest(r.method, r.path, r.ts, r.body))).toBe(r.digest)
  })

  it("signs a header the Card System can verify, and no other request", () => {
    const r = vectors.request
    const header = signCardRequest(priv, r.method, r.path, r.body, r.ts)
    const [pub, ts, sig] = header.split(".")
    expect(pub).toBe(vectors.authKey.publicKey)
    expect(ts).toBe(String(r.ts))
    const verify = (body: string) =>
      secp256k1.verify(
        hexToBytes(sig!),
        sha256(utf8ToBytes(`POST\n${r.path}\n${r.ts}\n${bytesToHex(sha256(utf8ToBytes(body)))}`)),
        hexToBytes(pub!),
        { prehash: false },
      )
    expect(verify(r.body)).toBe(true)
    expect(verify(`${r.body} `)).toBe(false)
  })

  it("signs a low-s compact signature", () => {
    const sig = signCardRequest(priv, "GET", "/vault", "", 1_800_000_000).split(".")[2]!
    expect(sig).toHaveLength(128)
    expect(secp256k1.Signature.fromCompact(sig).hasHighS()).toBe(false)
  })
})
