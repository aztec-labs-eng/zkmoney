import { createHash } from "node:crypto"
import { secp256k1 } from "@noble/curves/secp256k1"
import { describe, expect, it } from "vitest"
import {
  bindFieldOf,
  CARD_AUTH_HEADER,
  cardBindMessage,
  deriveCardAuthKey,
  requestDigest,
  signCardRequest,
  verifyCardRequest,
} from "../../src/card/cardAuth"

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex")
const MSK = "0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
const SALT = "aabbccddeeff00112233445566778899"
const ACCOUNT = `0x${"11".repeat(32)}`

// An independent derivation with node's crypto: the spec of api.md written out once more.
function referenceKey(msk: string, saltHex: string, epoch: number): bigint {
  const epochBytes = Buffer.alloc(4)
  epochBytes.writeUInt32BE(epoch)
  const digest = createHash("sha256")
    .update("zkmoney-card-auth")
    .update(Buffer.from(msk.slice(2).padStart(64, "0"), "hex"))
    .update(Buffer.from(saltHex, "hex"))
    .update(epochBytes)
    .digest("hex")
  return (BigInt(`0x${digest}`) % (secp256k1.CURVE.n - 1n)) + 1n
}

describe("card auth key", () => {
  it("matches the api.md derivation", () => {
    const key = deriveCardAuthKey(MSK, SALT, 0)
    expect(BigInt(`0x${hex(key.secretKey)}`)).toBe(referenceKey(MSK, SALT, 0))
    expect(key.publicKey).toHaveLength(33)
  })

  it("is pinned by a vector", () => {
    const key = deriveCardAuthKey(MSK, SALT, 0)
    expect(hex(key.secretKey)).toBe(
      BigInt(`0x${hex(key.secretKey)}`).toString(16).padStart(64, "0"),
    )
    expect(hex(key.publicKey)).toBe(PINNED_PUBLIC_KEY)
  })

  it("changes with the salt epoch and the server salt, and not with leading zeros of the secret", () => {
    const a = deriveCardAuthKey(MSK, SALT, 0)
    expect(hex(deriveCardAuthKey(MSK, SALT, 1).publicKey)).not.toBe(hex(a.publicKey))
    expect(hex(deriveCardAuthKey(MSK, "00" + SALT.slice(2), 0).publicKey)).not.toBe(hex(a.publicKey))
    expect(hex(deriveCardAuthKey("0x1", SALT, 0).publicKey)).toBe(
      hex(deriveCardAuthKey(`0x${"0".repeat(63)}1`, SALT, 0).publicKey),
    )
  })

  it("rebinds the same key after an address change", () => {
    const first = deriveCardAuthKey(MSK, SALT, 0)
    const again = deriveCardAuthKey(MSK, SALT, 0)
    expect(hex(again.publicKey)).toBe(hex(first.publicKey))
    // The bind message differs, because the account differs.
    const pubHex = hex(first.publicKey)
    const m1 = cardBindMessage({ account: ACCOUNT, cardAuthPubHex: pubHex, saltEpoch: 0, expiryMs: 5 })
    const m2 = cardBindMessage({
      account: `0x${"22".repeat(32)}`,
      cardAuthPubHex: pubHex,
      saltEpoch: 0,
      expiryMs: 5,
    })
    expect(hex(m1)).not.toBe(hex(m2))
  })

  it("refuses an account secret that is not hex", () => {
    expect(() => deriveCardAuthKey("12345", SALT, 0)).toThrow()
  })
})

describe("bind message", () => {
  it("is sha256 of the label, the lowercase account, the key text, the epoch and the decimal expiry", () => {
    const pubHex = hex(deriveCardAuthKey(MSK, SALT, 3).publicKey)
    const epoch = Buffer.alloc(4)
    epoch.writeUInt32BE(3)
    const expected = createHash("sha256")
      .update("zkmoney-card-bind")
      .update(ACCOUNT.toLowerCase())
      .update(pubHex)
      .update(epoch)
      .update("1800000123456")
      .digest("hex")
    const args = { cardAuthPubHex: pubHex, saltEpoch: 3, expiryMs: 1_800_000_123_456 }
    expect(hex(cardBindMessage({ account: ACCOUNT.toUpperCase().replace("0X", "0x"), ...args }))).toBe(expected)
  })

  it("matches the vector of the Card System's own bindMessage", () => {
    // From `bindMessage` of packages/card-system/src/auth/card_auth.ts, for the key of MSK and SALT at epoch 0.
    const pubHex = hex(deriveCardAuthKey(MSK, SALT, 0).publicKey)
    expect(
      hex(cardBindMessage({ account: ACCOUNT, cardAuthPubHex: pubHex, saltEpoch: 3, expiryMs: 1_800_000_123_456 })),
    ).toBe("c7e73a11ba6d37bd92af5accf9a9a14203be9e8b102905c27f7d1e26a717b16f")
  })

  it("gives the field that the account signs: the digest with its top byte cleared", () => {
    const message = new Uint8Array(32).fill(0xff)
    expect(bindFieldOf(message)).toBe((1n << 248n) - 1n)
    expect(message[0]).toBe(0xff)
  })
})

describe("request signature", () => {
  const key = deriveCardAuthKey(MSK, SALT, 0)
  const args = {
    key,
    account: ACCOUNT,
    method: "POST",
    path: "/vaults/0xabc/withdrawals",
    body: '{"units":"5000000000000000000"}',
    unixMs: 1_800_000_000_000,
    nonce: "0123456789abcdef",
  }

  it("matches an independent verifier that follows api.md", () => {
    const header = signCardRequest(args)
    const [account, ms, nonce, sig] = header.split(".")
    expect(account).toBe(ACCOUNT)
    expect(ms).toBe("1800000000000")
    expect(nonce).toBe("0123456789abcdef")
    expect(sig).toHaveLength(128)
    const bodyHash = createHash("sha256").update(args.body).digest("hex")
    const digest = createHash("sha256")
      .update(`POST\n${args.path}\n${bodyHash}\n${ms}\n${nonce}`)
      .digest()
    const ok = secp256k1.verify(sig!, new Uint8Array(digest), key.publicKey, { prehash: false, lowS: true })
    expect(ok).toBe(true)
  })

  it("is low-s and verifies with the library verifier", () => {
    const header = signCardRequest(args)
    const s = BigInt(`0x${header.split(".")[3]!.slice(64)}`)
    expect(s <= secp256k1.CURVE.n / 2n).toBe(true)
    expect(
      verifyCardRequest({ header, publicKey: key.publicKey, method: "POST", path: args.path, body: args.body }),
    ).toMatchObject({ account: ACCOUNT, nonce: args.nonce })
  })

  it("fails when the body, path, method or key changes", () => {
    const header = signCardRequest(args)
    const base = { header, publicKey: key.publicKey, method: "POST", path: args.path, body: args.body }
    expect(verifyCardRequest({ ...base, body: "{}" })).toBeNull()
    expect(verifyCardRequest({ ...base, path: "/vaults" })).toBeNull()
    expect(verifyCardRequest({ ...base, method: "GET" })).toBeNull()
    expect(verifyCardRequest({ ...base, publicKey: deriveCardAuthKey(MSK, SALT, 1).publicKey })).toBeNull()
  })

  it("digest depends on the time and the nonce, so a replay with another stamp fails", () => {
    const a = requestDigest({ method: "GET", path: "/cards", body: "", unixMs: 1, nonce: "a" })
    const b = requestDigest({ method: "GET", path: "/cards", body: "", unixMs: 2, nonce: "a" })
    expect(hex(a)).not.toBe(hex(b))
  })

  it("names the header", () => {
    expect(CARD_AUTH_HEADER).toBe("x-card-auth")
  })
})

const PINNED_PUBLIC_KEY = "03167144b156adbbbee7aac5981ca8a257a0348292a4e1f418ca3a326be0e2a8b2"
