import { p256 } from "@noble/curves/p256"
import { bytesToHex } from "@noble/hashes/utils"
import { describe, expect, it } from "vitest"
import {
  bindDigest,
  cardAuthHeader,
  cardAuthPublicKey,
  deriveCardAuthKey,
  requestDigest,
} from "../../../src/engine/card/cardAuth"

// Vectors computed with Python (hmac, hashlib and pure-Python P-256), not with this code.
const MSK = Uint8Array.from({ length: 32 }, (_, i) => i)
const SALT = new Uint8Array(16).fill(7)
const ACCOUNT = `0x${"00".repeat(31)}2a`

describe("card auth key", () => {
  it("derives the P-256 key from the account secret and the server salt", () => {
    const sk = deriveCardAuthKey(MSK, SALT)
    expect(bytesToHex(sk)).toBe("cd9810c3ca09e6da1db3623a595c8686d2f664a88ce62c34e97f886ac0929f15")
    expect(cardAuthPublicKey(sk)).toBe(
      "0416c207b18c921dd989f82a7bad264a2cad28f7ab376181ce0ecf934283553302b6a6ea373c1321c2f3f56ed0991bf2c1d5be0f4e382692106ddb320f91e399f7",
    )
  })

  it("gives another key after the server salt rotates", () => {
    const rotated = deriveCardAuthKey(MSK, new Uint8Array(16).fill(8))
    expect(bytesToHex(rotated)).not.toBe(bytesToHex(deriveCardAuthKey(MSK, SALT)))
  })
})

describe("bind digest", () => {
  it("hashes the domain, account, key, salt and nonce", () => {
    const authPubKey = cardAuthPublicKey(deriveCardAuthKey(MSK, SALT))
    const digest = bindDigest({
      account: ACCOUNT,
      authPubKey,
      serverSalt: SALT,
      nonce: new Uint8Array(8).fill(9),
    })
    expect(bytesToHex(digest)).toBe(
      "53ab4f493e911fad03c4bb555803f581678ca3f4b4b88d931cdf51bd8591d604",
    )
  })
})

describe("request signature", () => {
  const req = {
    account: ACCOUNT,
    method: "POST",
    path: "/cards/issue",
    body: '{"a":1}',
    ts: 1700000000,
  }

  it("signs sha256 of method, path, body hash and time", () => {
    expect(bytesToHex(requestDigest(req))).toBe(
      "72d305dc5217a3d6120bfcc8efc5da57c62ecca9febdcf074dda6b5dda0ae647",
    )
  })

  it("makes a header that the public key verifies", () => {
    const sk = deriveCardAuthKey(MSK, SALT)
    const [account, ts, sig] = cardAuthHeader(sk, req).split(".")
    expect(account).toBe(ACCOUNT)
    expect(ts).toBe("1700000000")
    const raw = Uint8Array.from(atob(sig!.replace(/-/g, "+").replace(/_/g, "/")), (c) =>
      c.charCodeAt(0),
    )
    expect(raw.length).toBe(64)
    expect(p256.verify(raw, requestDigest(req), p256.getPublicKey(sk), { lowS: true })).toBe(true)
  })

  it("does not verify for another body", () => {
    const sk = deriveCardAuthKey(MSK, SALT)
    const sig = cardAuthHeader(sk, req).split(".")[2]!
    const raw = Uint8Array.from(atob(sig.replace(/-/g, "+").replace(/_/g, "/")), (c) =>
      c.charCodeAt(0),
    )
    expect(
      p256.verify(raw, requestDigest({ ...req, body: '{"a":2}' }), p256.getPublicKey(sk)),
    ).toBe(false)
  })
})
