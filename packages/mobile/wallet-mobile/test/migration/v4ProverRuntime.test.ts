import { describe, expect, it, vi } from "vitest"
import {
  aggregateExitTotal,
  allUnitsLanded,
  buildRefundSubmitArgs,
  buildV4ProofMaterial,
  classifyDepositBuildFailure,
  connectFrozenTeeSigner,
  depositOutcomeReason,
  landedFromCandidates,
  landedFromSpentFlags,
  noteDaoToNullificationEffectFields,
  resolveExitProof,
  rowsToFlip,
  selectRefundableNotes,
  selectUnitsToSubmit,
  selectV4AuthMode,
  unitIsEmpty,
  unitLanded,
  type ExitUnitEvidence,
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

const field = (v: bigint) => ({ toBigInt: () => v })

describe("noteDaoToNullificationEffectFields (escrow mirror)", () => {
  it("maps packed AssertedNote items in wire order", () => {
    const items = [field(10n), field(2n), field(3n), field(4n), field(5n), field(6n)]
    const mapped = noteDaoToNullificationEffectFields(items)
    expect(mapped).not.toBeNull()
    expect(mapped!.amount.toBigInt()).toBe(10n)
    expect(mapped!.randomness.toBigInt()).toBe(2n)
    expect(mapped!.signature.sLo.toBigInt()).toBe(3n)
    expect(mapped!.signature.sHi.toBigInt()).toBe(4n)
    expect(mapped!.signature.rLo.toBigInt()).toBe(5n)
    expect(mapped!.signature.rHi.toBigInt()).toBe(6n)
  })

  it("throws on fewer than 6 packed fields", () => {
    expect(() => noteDaoToNullificationEffectFields([field(1n), field(2n)])).toThrow(/expected >=6/)
  })

  it("filters a zero-amount note (spent escrow)", () => {
    const items = [field(0n), field(2n), field(3n), field(4n), field(5n), field(6n)]
    expect(noteDaoToNullificationEffectFields(items)).toBeNull()
  })
})

const unit = (over: Partial<ExitUnitEvidence> = {}): ExitUnitEvidence => ({
  key: "0xrow",
  kind: "escrow",
  candidateAmounts: [10n],
  landed: false,
  ...over,
})

describe("exit-unit evidence mirrors (escrow legs)", () => {
  // AE6: three units, one landed — only the two un-landed are submitted.
  it("selectUnitsToSubmit returns exactly the un-landed nonempty units", () => {
    const units = [
      unit({ key: "account", kind: "account", candidateAmounts: [100n], landed: true }),
      unit({ key: "0xa", candidateAmounts: [10n] }),
      unit({ key: "0xb", candidateAmounts: [10n] }),
    ]
    expect(selectUnitsToSubmit(units).map((u) => u.key)).toEqual(["0xa", "0xb"])
    expect(allUnitsLanded(units)).toBe(false)
    const afterLanding = units.map((u) => ({ ...u, landed: true }))
    expect(selectUnitsToSubmit(afterLanding)).toEqual([])
    expect(allUnitsLanded(afterLanding)).toBe(true)
  })

  // AE7: all units empty — nothing submittable, aggregate 0, never "landed".
  it("all-empty units aggregate to 0 with nothing to submit", () => {
    const units = [
      unit({ key: "account", kind: "account", candidateAmounts: [] }),
      unit({ key: "0xa", candidateAmounts: [] }),
    ]
    expect(aggregateExitTotal(units)).toBe(0n)
    expect(selectUnitsToSubmit(units)).toEqual([])
    expect(allUnitsLanded(units)).toBe(false)
  })

  // AE3: an empty escrow unit beside a nonempty one contributes nothing.
  it("an empty unit contributes nothing while its sibling stays exitable", () => {
    const units = [
      unit({ key: "0xclaimed", candidateAmounts: [] }),
      unit({ key: "0xlive", candidateAmounts: [10n] }),
    ]
    expect(aggregateExitTotal(units)).toBe(10n)
    expect(selectUnitsToSubmit(units).map((u) => u.key)).toEqual(["0xlive"])
    expect(unitLanded(units[0])).toBe(false)
  })

  it("aggregateExitTotal sums candidate amounts across units (AE1 shape)", () => {
    const units = [
      unit({ key: "account", kind: "account", candidateAmounts: [60n, 40n] }),
      unit({ key: "0xa", candidateAmounts: [10n] }),
      unit({ key: "0xb", candidateAmounts: [10n] }),
    ]
    expect(aggregateExitTotal(units)).toBe(120n)
  })

  it("an empty unit is never landed, even if flagged", () => {
    expect(unitLanded(unit({ candidateAmounts: [], landed: true }))).toBe(false)
  })
})

describe("landedFromSpentFlags (strict all-candidates landed)", () => {
  it("is landed only when EVERY candidate nullifier is spent", () => {
    expect(landedFromSpentFlags([true, true, true])).toBe(true)
    // A partial round (first candidate spent, rest not) is NOT landed — the guard against
    // reading landed after one capped refund round leaves notes behind.
    expect(landedFromSpentFlags([true, false])).toBe(false)
    expect(landedFromSpentFlags([false, true])).toBe(false)
  })

  it("an empty candidate set is never landed", () => {
    expect(landedFromSpentFlags([])).toBe(false)
  })

  it("a single spent candidate is landed", () => {
    expect(landedFromSpentFlags([true])).toBe(true)
  })
})

describe("rowsToFlip (R15 gate)", () => {
  // AE8: empty units never flip — a zero-note discovery is ambiguous and the flip is monotonic.
  it("flips only exited-and-landed escrow rows; empty and account units never flip", () => {
    const units = [
      unit({ key: "account", kind: "account", candidateAmounts: [100n], landed: true }),
      unit({ key: "0xlanded", candidateAmounts: [10n], landed: true }),
      unit({ key: "0xpending", candidateAmounts: [10n], landed: false }),
      unit({ key: "0xempty", candidateAmounts: [], landed: true }),
    ]
    expect(rowsToFlip(units)).toEqual(["0xlanded"])
  })

  it("returns nothing when no escrow unit landed", () => {
    expect(rowsToFlip([unit({ key: "0xa" }), unit({ key: "account", kind: "account", candidateAmounts: [1n] })])).toEqual([])
  })

  it("never flips a deposit unit, even exited-and-landed (kind filter)", () => {
    const units = [
      unit({ key: "0xsipa:5", kind: "deposit", candidateAmounts: [50n], landed: true }),
      unit({ key: "0xrow", kind: "escrow", candidateAmounts: [10n], landed: true }),
    ]
    expect(rowsToFlip(units)).toEqual(["0xrow"])
  })
})

const depositUnit = (over: Partial<ExitUnitEvidence> = {}): ExitUnitEvidence => ({
  key: "0xsipa:5",
  kind: "deposit",
  candidateAmounts: [50n],
  landed: false,
  ...over,
})

describe("deposit units (U4)", () => {
  it("a deposit unit is landed when its claim nullifier is spent", () => {
    expect(unitLanded(depositUnit({ landed: true }))).toBe(true)
    expect(unitLanded(depositUnit())).toBe(false)
  })

  it("a benign (already-claimed) unit masks as empty everywhere", () => {
    const benign = depositUnit({ benign: true })
    expect(unitIsEmpty(benign)).toBe(true)
    expect(unitLanded(benign)).toBe(false)
    expect(unitLanded({ ...benign, landed: true })).toBe(false)
    expect(rowsToFlip([{ ...benign, landed: true }])).toEqual([])
  })

  it("a benign unit is excluded from submit/landed/total but an un-landed sibling still blocks", () => {
    const units = [
      depositUnit({ key: "0xsipa:1", benign: true }),
      depositUnit({ key: "0xsipa:2", candidateAmounts: [30n] }),
      unit({ key: "account", kind: "account", candidateAmounts: [100n], landed: true }),
    ]
    expect(selectUnitsToSubmit(units).map((u) => u.key)).toEqual(["0xsipa:2"])
    expect(aggregateExitTotal(units)).toBe(130n)
    expect(allUnitsLanded(units)).toBe(false)
    const afterLanding = units.map((u) => (u.benign ? u : { ...u, landed: true }))
    expect(allUnitsLanded(afterLanding)).toBe(true)
  })

  it("all-benign deposit units are never collectively landed (nothing nonempty)", () => {
    expect(allUnitsLanded([depositUnit({ benign: true, landed: true })])).toBe(false)
  })

  it("a transient unit masks as empty everywhere (never submits, lands, aggregates, or flips)", () => {
    const transient = depositUnit({ transient: true })
    expect(unitIsEmpty(transient)).toBe(true)
    expect(unitLanded({ ...transient, landed: true })).toBe(false)
    expect(selectUnitsToSubmit([transient])).toEqual([])
    expect(aggregateExitTotal([transient])).toBe(0n)
    expect(rowsToFlip([{ ...transient, landed: true }])).toEqual([])
  })

  it("a transient unit is excluded but its siblings still prove/submit", () => {
    const units = [
      depositUnit({ key: "0xsipa:1", transient: true }),
      depositUnit({ key: "0xsipa:2", candidateAmounts: [30n] }),
    ]
    expect(selectUnitsToSubmit(units).map((u) => u.key)).toEqual(["0xsipa:2"])
    expect(aggregateExitTotal(units)).toBe(30n)
  })
})

describe("depositOutcomeReason (outcome vocabulary)", () => {
  it("benign reads already-claimed, transient reads transient", () => {
    expect(depositOutcomeReason(depositUnit({ benign: true }))).toBe("already-claimed")
    expect(depositOutcomeReason(depositUnit({ transient: true }))).toBe("transient")
  })

  it("benign wins over transient", () => {
    expect(depositOutcomeReason(depositUnit({ benign: true, transient: true }))).toBe("already-claimed")
  })

  it("no reason on a plain deposit or any non-deposit unit", () => {
    expect(depositOutcomeReason(depositUnit())).toBeUndefined()
    expect(depositOutcomeReason(unit({ kind: "escrow" }))).toBeUndefined()
  })
})

describe("classifyDepositBuildFailure (KTD2)", () => {
  it("routes a missing frozen-history membership witness to the unprocessed fallback", () => {
    expect(
      classifyDepositBuildFailure("No L1->L2 membership witness for deposit message 0x… at 0x…"),
    ).toBe("fallback-unprocessed")
  })

  it("classifies already-claimed ONLY on the claim-nullifier non-inclusion miss (both pin variants)", () => {
    expect(
      classifyDepositBuildFailure("Could not compute low-nullifier witness for claim nullifier 0x…"),
    ).toBe("already-claimed")
    expect(classifyDepositBuildFailure("Cannot prove nullifier non-inclusion")).toBe("already-claimed")
  })

  it("everything else is transient", () => {
    expect(classifyDepositBuildFailure("Anchor block 0x… is not in archive 0x…")).toBe("transient")
    expect(classifyDepositBuildFailure("fetch failed")).toBe("transient")
  })

  it("membership-witness escalation wins over the benign patterns (precedence pin)", () => {
    expect(
      classifyDepositBuildFailure(
        "No L1->L2 membership witness: could not compute low-nullifier witness for 0x…",
      ),
    ).toBe("fallback-unprocessed")
  })
})
