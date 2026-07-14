import { describe, expect, it, vi } from "vitest"
import {
  buildRefundSubmitArgs,
  buildV4ProofMaterial,
  connectFrozenTeeSigner,
  landedFromCandidates,
  resolveExitProof,
  selectRefundableNotes,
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

describe("selectRefundableNotes (U3)", () => {
  const candidates = [
    { note: "A", nullifier: "nA" },
    { note: "B", nullifier: "nB" },
    { note: "C", nullifier: "nC" },
  ]

  it("drops notes whose nullifier is already spent", () => {
    expect(selectRefundableNotes(candidates, [false, true, false], 10)).toEqual(["A", "C"])
  })

  it("caps the refundable set at max per round", () => {
    expect(selectRefundableNotes(candidates, [false, false, false], 2)).toEqual(["A", "B"])
  })

  it("returns empty once every candidate is spent (post-landing)", () => {
    expect(selectRefundableNotes(candidates, [true, true, true], 10)).toEqual([])
  })
})

describe("resolveExitProof (U3/KTD3)", () => {
  const material = { proof: new Uint8Array([1]) }

  it("reuses a warm cache for the same recipient (no re-prove)", async () => {
    const reprove = vi.fn(async () => ({ proof: new Uint8Array([9]) }))
    const out = await resolveExitProof({
      cache: { l1Recipient: "0xrec", material },
      l1Recipient: "0xrec",
      reprove,
    })
    expect(out).toBe(material)
    expect(reprove).not.toHaveBeenCalled()
  })

  it("re-proves on a cold cache (restart at withdrawing)", async () => {
    const fresh = { proof: new Uint8Array([9]) }
    const reprove = vi.fn(async () => fresh)
    const out = await resolveExitProof({ cache: null, l1Recipient: "0xrec", reprove })
    expect(out).toBe(fresh)
    expect(reprove).toHaveBeenCalledTimes(1)
  })

  it("re-proves rather than submit a proof bound to a different recipient", async () => {
    const fresh = { proof: new Uint8Array([9]) }
    const reprove = vi.fn(async () => fresh)
    const out = await resolveExitProof({
      cache: { l1Recipient: "0xOTHER", material },
      l1Recipient: "0xrec",
      reprove,
    })
    expect(out).toBe(fresh)
    expect(reprove).toHaveBeenCalledTimes(1)
  })
})

describe("landedFromCandidates (U3/KTD3)", () => {
  it("reads the first candidate nullifier's spentness", async () => {
    const isSpent = vi.fn(async (n: string) => n === "nA")
    expect(await landedFromCandidates({ candidateNullifiers: ["nA", "nB"], isSpent })).toBe(true)
    expect(isSpent).toHaveBeenCalledWith("nA")
  })

  it("is not landed when the first candidate is unspent", async () => {
    const isSpent = vi.fn(async () => false)
    expect(await landedFromCandidates({ candidateNullifiers: ["nA"], isSpent })).toBe(false)
  })

  it("returns false on empty evidence without touching the chain", async () => {
    const isSpent = vi.fn(async () => true)
    expect(await landedFromCandidates({ candidateNullifiers: [], isSpent })).toBe(false)
    expect(isSpent).not.toHaveBeenCalled()
  })
})

describe("buildRefundSubmitArgs (U3/KTD1)", () => {
  it("pins the processor tip to 0 and forwards the material verbatim", () => {
    const material = {
      amount: 350n,
      nullifiers: [{ toString: () => "0xn" }],
      proof: new Uint8Array([0xab]),
      signature: { toString: () => "0xsig" },
    }
    const args = buildRefundSubmitArgs(material, "0xrecipient")
    expect(args.processorTip).toBe(0n)
    expect(args.l1Recipient).toBe("0xrecipient")
    expect(args.amount).toBe(350n)
    expect(args.nullifiers).toBe(material.nullifiers)
    expect(args.proof).toBe(material.proof)
    expect(args.signature).toBe(material.signature)
  })
})
