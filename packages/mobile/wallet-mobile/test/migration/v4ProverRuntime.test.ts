import { describe, expect, it, vi } from "vitest"
import {
  buildV4ProofMaterial,
  connectFrozenTeeSigner,
  selectV4AuthMode,
} from "@/migration/v4ProverRuntime"

describe("selectV4AuthMode (U3)", () => {
  it("selects ECDSA for a test account", () => {
    expect(selectV4AuthMode(true)).toBe("ecdsa")
  })
  it("selects WebAuthn for a production (passkey) account", () => {
    expect(selectV4AuthMode(false)).toBe("webauthn")
  })
})

describe("connectFrozenTeeSigner (U4)", () => {
  it("connects at the manifest enclaveUrl bound to the frozen portal", async () => {
    const connect = vi.fn(async (_url: string, _portal: string) => ({ id: "signer" }))
    const signer = await connectFrozenTeeSigner({
      enclaveUrl: "https://enclave.example",
      frozenPortalAddress: `0x${"aa".repeat(20)}`,
      connect,
    })
    expect(connect).toHaveBeenCalledWith("https://enclave.example", `0x${"aa".repeat(20)}`)
    expect(signer).toEqual({ id: "signer" })
  })

  it("fails loud on a missing/blank enclaveUrl (never connects)", async () => {
    const connect = vi.fn()
    await expect(
      connectFrozenTeeSigner({ enclaveUrl: "", frozenPortalAddress: `0x${"aa".repeat(20)}`, connect }),
    ).rejects.toThrow(/enclaveUrl is missing/)
    expect(connect).not.toHaveBeenCalled()
  })

  it("fails loud on a missing frozen portal", async () => {
    const connect = vi.fn()
    await expect(
      connectFrozenTeeSigner({ enclaveUrl: "https://enclave.example", frozenPortalAddress: "", connect }),
    ).rejects.toThrow(/portalAddress is missing/)
    expect(connect).not.toHaveBeenCalled()
  })
})

describe("buildV4ProofMaterial (U5)", () => {
  it("maps a mocked refund-proof builder to material with the summed amount", async () => {
    const notes = [{ amount: 100n }, { amount: 250n }]
    const teeSigner = { id: "tee" }
    const buildRefundProof = vi.fn(async () => ({
      proof: new Uint8Array([0xab, 0xcd]),
      nullifiers: [{ toString: () => "0x" + "66".repeat(32) }],
      signature: { toString: () => "0x" + "88".repeat(65) },
    }))
    const material = await buildV4ProofMaterial({ notes, teeSigner, buildRefundProof })
    expect(buildRefundProof).toHaveBeenCalledWith(teeSigner, notes)
    expect(material.amount).toBe(350n)
    expect(material.proof).toEqual(new Uint8Array([0xab, 0xcd]))
    expect(material.nullifiers[0].toString()).toBe("0x" + "66".repeat(32))
    expect(material.signature.toString()).toBe("0x" + "88".repeat(65))
  })

  it("sums to zero for an empty note set", async () => {
    const buildRefundProof = vi.fn(async () => ({
      proof: new Uint8Array([0x01]),
      nullifiers: [{ toString: () => "0x" + "11".repeat(32) }],
      signature: { toString: () => "0x1b" },
    }))
    const material = await buildV4ProofMaterial({ notes: [], teeSigner: {}, buildRefundProof })
    expect(material.amount).toBe(0n)
  })
})
