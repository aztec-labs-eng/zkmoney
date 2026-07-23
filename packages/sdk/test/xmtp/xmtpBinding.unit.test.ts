import { describe, it, expect } from "vitest"
import { getAddress, type Hex } from "viem"
import { keccak_256 } from "@noble/hashes/sha3"
import { bytesToHex, hexToBytes } from "@noble/hashes/utils"
import { XMTP_KV_KEY } from "@obsidion/core/oxide"
import { deriveXmtpSigner } from "../../src/xmtp/xmtpCrypto.js"
import {
  buildXmtpBinding,
  verifyXmtpBinding,
  XMTP_BINDING_ENVELOPE_LENGTH,
} from "../../src/xmtp/xmtpBinding.js"

const SECRET = 0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdefn
const OTHER_SECRET = 0xfedcba0987654321fedcba0987654321fedcba0987654321fedcba0987654321n
const ACCOUNT = getAddress("0x1111111111111111111111111111111111111111")
const OTHER_ACCOUNT = getAddress("0x2222222222222222222222222222222222222222")
const CHAIN_ID = 11155111 // Sepolia

describe("XMTP_KV_KEY", () => {
  it("is the precomputed keccak256 of the documented preimage (drift guard)", () => {
    const recomputed = `0x${bytesToHex(keccak_256(new TextEncoder().encode("OBSIDION_XMTP_BINDING")))}`
    expect(XMTP_KV_KEY).toBe(recomputed)
  })
})

describe("buildXmtpBinding / verifyXmtpBinding", () => {
  it("round-trips to the derived address for the correct account + chain", async () => {
    const material = deriveXmtpSigner(SECRET)
    const envelope = buildXmtpBinding({ xmtpMaterial: material, account: ACCOUNT, chainId: CHAIN_ID })
    const result = await verifyXmtpBinding(envelope, { account: ACCOUNT, chainId: CHAIN_ID })
    expect(result?.xmtpAddress).toBe(material.address)
  })

  it("produces a fixed 86-byte envelope (allowlist-cap regression guard)", () => {
    const material = deriveXmtpSigner(SECRET)
    const envelope = buildXmtpBinding({ xmtpMaterial: material, account: ACCOUNT, chainId: CHAIN_ID })
    expect(XMTP_BINDING_ENVELOPE_LENGTH).toBe(86)
    expect(hexToBytes(envelope.slice(2)).length).toBe(86)
  })

  it("rejects a binding verified against a different account", async () => {
    const material = deriveXmtpSigner(SECRET)
    const envelope = buildXmtpBinding({ xmtpMaterial: material, account: ACCOUNT, chainId: CHAIN_ID })
    expect(
      await verifyXmtpBinding(envelope, { account: OTHER_ACCOUNT, chainId: CHAIN_ID }),
    ).toBeNull()
  })

  it("rejects a binding verified against a different chain", async () => {
    const material = deriveXmtpSigner(SECRET)
    const envelope = buildXmtpBinding({ xmtpMaterial: material, account: ACCOUNT, chainId: CHAIN_ID })
    expect(await verifyXmtpBinding(envelope, { account: ACCOUNT, chainId: 1 })).toBeNull()
  })

  it("rejects a tampered address (recovered signer no longer matches)", async () => {
    const material = deriveXmtpSigner(SECRET)
    const envelope = buildXmtpBinding({ xmtpMaterial: material, account: ACCOUNT, chainId: CHAIN_ID })
    const bytes = hexToBytes(envelope.slice(2))
    bytes[1] ^= 0xff // flip a byte inside the packed address
    const tampered = `0x${bytesToHex(bytes)}` as Hex
    expect(await verifyXmtpBinding(tampered, { account: ACCOUNT, chainId: CHAIN_ID })).toBeNull()
  })

  it("rejects an unknown version byte", async () => {
    const material = deriveXmtpSigner(SECRET)
    const envelope = buildXmtpBinding({ xmtpMaterial: material, account: ACCOUNT, chainId: CHAIN_ID })
    const bytes = hexToBytes(envelope.slice(2))
    bytes[0] = 0x02
    expect(
      await verifyXmtpBinding(`0x${bytesToHex(bytes)}` as Hex, { account: ACCOUNT, chainId: CHAIN_ID }),
    ).toBeNull()
  })

  it("rejects truncated / oversized / non-hex input without throwing", async () => {
    const material = deriveXmtpSigner(SECRET)
    const envelope = buildXmtpBinding({ xmtpMaterial: material, account: ACCOUNT, chainId: CHAIN_ID })
    const truncated = envelope.slice(0, envelope.length - 2) as Hex
    const oversized = `${envelope}ab` as Hex
    expect(await verifyXmtpBinding(truncated, { account: ACCOUNT, chainId: CHAIN_ID })).toBeNull()
    expect(await verifyXmtpBinding(oversized, { account: ACCOUNT, chainId: CHAIN_ID })).toBeNull()
    expect(await verifyXmtpBinding("0xnothex" as Hex, { account: ACCOUNT, chainId: CHAIN_ID })).toBeNull()
    expect(
      await verifyXmtpBinding("not-a-hex-string" as unknown as Hex, {
        account: ACCOUNT,
        chainId: CHAIN_ID,
      }),
    ).toBeNull()
  })

  it("distinguishes two different signers' bindings", async () => {
    const a = deriveXmtpSigner(SECRET)
    const b = deriveXmtpSigner(OTHER_SECRET)
    const envA = buildXmtpBinding({ xmtpMaterial: a, account: ACCOUNT, chainId: CHAIN_ID })
    const resA = await verifyXmtpBinding(envA, { account: ACCOUNT, chainId: CHAIN_ID })
    expect(resA?.xmtpAddress).toBe(a.address)
    expect(resA?.xmtpAddress).not.toBe(b.address)
  })
})
