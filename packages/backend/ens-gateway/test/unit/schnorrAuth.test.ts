import { describe, expect, it } from "vitest"
import { Fr } from "@aztec/foundation/curves/bn254"
import { Schnorr } from "@aztec/foundation/crypto/schnorr"
import {
  deriveTagSigningKey,
  computeRegisterMessage,
  computeUpdateMessage,
  verifyTagSignature,
} from "../../src/utils/schnorrAuth.js"

// ── Helpers ──────────────────────────────────────────────────────────────────────

const ADDR_66 = "0x" + "ab".repeat(32) // 66-char hex address
const GRUMPKIN_66 = "0x" + "cd".repeat(32) // 66-char hex grumpkin key

/** Replicate mobile fork's length-prefix wrapping for constructSignature */
function withLengthPrefix(msg: Uint8Array): Buffer {
  const prefix = Buffer.alloc(4)
  prefix.writeUInt32BE(msg.length, 0)
  return Buffer.concat([prefix, msg])
}

// ── Tests ────────────────────────────────────────────────────────────────────────

describe("computeRegisterMessage", () => {
  it("is deterministic (same inputs produce same output)", () => {
    const h1 = computeRegisterMessage("alice", ADDR_66, GRUMPKIN_66)
    const h2 = computeRegisterMessage("alice", ADDR_66, GRUMPKIN_66)
    expect(h1.toString("hex")).toBe(h2.toString("hex"))
  })

  it("differs for different tags", () => {
    const h1 = computeRegisterMessage("alice", ADDR_66, GRUMPKIN_66)
    const h2 = computeRegisterMessage("bob", ADDR_66, GRUMPKIN_66)
    expect(h1.toString("hex")).not.toBe(h2.toString("hex"))
  })
})

describe("computeUpdateMessage", () => {
  it("is deterministic (same inputs produce same output)", () => {
    const h1 = computeUpdateMessage("alice", "alice2", ADDR_66)
    const h2 = computeUpdateMessage("alice", "alice2", ADDR_66)
    expect(h1.toString("hex")).toBe(h2.toString("hex"))
  })

  it("swapped oldTag/newTag produces different hash", () => {
    const h1 = computeUpdateMessage("alice", "bob", ADDR_66)
    const h2 = computeUpdateMessage("bob", "alice", ADDR_66)
    expect(h1.toString("hex")).not.toBe(h2.toString("hex"))
  })
})

describe("deriveTagSigningKey", () => {
  it("produces different keys for different secrets", () => {
    const k1 = deriveTagSigningKey(Fr.ZERO)
    const k2 = deriveTagSigningKey(new Fr(1n))
    expect(k1.toBuffer().toString("hex")).not.toBe(k2.toBuffer().toString("hex"))
  })
})

describe("sign + verify roundtrip", () => {
  it("signs and verifies a register message (with mobile length prefix)", async () => {
    const schnorr = new Schnorr()
    const secretKey = Fr.ZERO
    const signingKey = deriveTagSigningKey(secretKey)
    const pubKey = await schnorr.computePublicKey(signingKey)

    const msg = computeRegisterMessage("alice", ADDR_66, pubKey.toString())
    // Sign with length prefix (matching mobile fork behavior)
    const sig = await schnorr.constructSignature(withLengthPrefix(msg), signingKey)

    const valid = await verifyTagSignature(msg, pubKey, sig)
    expect(valid).toBe(true)
  })

  it("rejects wrong public key", async () => {
    const schnorr = new Schnorr()

    const signingKey1 = deriveTagSigningKey(Fr.ZERO)
    const pubKey1 = await schnorr.computePublicKey(signingKey1)
    const msg = computeRegisterMessage("alice", ADDR_66, pubKey1.toString())
    const sig = await schnorr.constructSignature(withLengthPrefix(msg), signingKey1)

    const signingKey2 = deriveTagSigningKey(new Fr(1n))
    const pubKey2 = await schnorr.computePublicKey(signingKey2)

    const valid = await verifyTagSignature(msg, pubKey2, sig)
    expect(valid).toBe(false)
  })

  it("rejects tampered message", async () => {
    const schnorr = new Schnorr()
    const signingKey = deriveTagSigningKey(Fr.ZERO)
    const pubKey = await schnorr.computePublicKey(signingKey)

    const msg = computeRegisterMessage("alice", ADDR_66, pubKey.toString())
    const sig = await schnorr.constructSignature(withLengthPrefix(msg), signingKey)

    const tamperedMsg = computeRegisterMessage("bob", ADDR_66, pubKey.toString())
    const valid = await verifyTagSignature(tamperedMsg, pubKey, sig)
    expect(valid).toBe(false)
  })
})
