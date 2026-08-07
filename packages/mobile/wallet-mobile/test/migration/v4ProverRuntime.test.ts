import { describe, expect, it, vi } from "vitest"
import {
  aggregateExitTotal,
  allUnitsLanded,
  batchIndexFromSpent,
  buildV4ProofMaterial,
  classifyDepositBuildFailure,
  connectFrozenTeeSigner,
  depositOutcomeReason,
  landedFromCandidates,
  landedFromSpentFlags,
  noteDaoToNullificationEffectFields,
  resolveExitProof,
  rowsToFlip,
  selectNextPayloadUnit,
  selectNotesByNullifier,
  selectRefundableNotes,
  selectUnitsToSubmit,
  selectV4AuthMode,
  unitIsEmpty,
  unitLanded,
  type ExitUnitEvidence,
} from "@/migration/v4ProverRuntime"

describe("selectV4AuthMode", () => {
  it("selects ECDSA for a test account", () => {
    expect(selectV4AuthMode(true)).toBe("ecdsa")
  })
  it("selects WebAuthn for a production (passkey) account", () => {
    expect(selectV4AuthMode(false)).toBe("webauthn")
  })
})

describe("connectFrozenTeeSigner", () => {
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
      connectFrozenTeeSigner({
        enclaveUrl: "",
        frozenPortalAddress: `0x${"aa".repeat(20)}`,
        connect,
      }),
    ).rejects.toThrow(/enclaveUrl is missing/)
    expect(connect).not.toHaveBeenCalled()
  })

  it("fails loud on a missing frozen portal", async () => {
    const connect = vi.fn()
    await expect(
      connectFrozenTeeSigner({
        enclaveUrl: "https://enclave.example",
        frozenPortalAddress: "",
        connect,
      }),
    ).rejects.toThrow(/portalAddress is missing/)
    expect(connect).not.toHaveBeenCalled()
  })
})

describe("buildV4ProofMaterial", () => {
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

describe("selectRefundableNotes", () => {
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

describe("resolveExitProof", () => {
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

describe("landedFromCandidates", () => {
  it("is landed only when every candidate is spent", async () => {
    const isSpent = vi.fn(async () => true)
    expect(await landedFromCandidates({ candidateNullifiers: ["nA", "nB"], isSpent })).toBe(true)
  })

  // A unit above the per-round refund cap partially lands after round one; reading the first
  // candidate alone would call that landed and strand the rest.
  it("is not landed when a later candidate is still unspent", async () => {
    const isSpent = vi.fn(async (n: string) => n === "nA")
    expect(await landedFromCandidates({ candidateNullifiers: ["nA", "nB"], isSpent })).toBe(false)
  })

  it("returns false on empty evidence without touching the chain", async () => {
    const isSpent = vi.fn(async () => true)
    expect(await landedFromCandidates({ candidateNullifiers: [], isSpent })).toBe(false)
    expect(isSpent).not.toHaveBeenCalled()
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
  // three units, one landed — the aggregate is not landed until all of them are.
  it("reports not-landed while any nonempty unit is outstanding", () => {
    const units = [
      unit({ key: "account", kind: "account", candidateAmounts: [100n], landed: true }),
      unit({ key: "0xa", candidateAmounts: [10n] }),
      unit({ key: "0xb", candidateAmounts: [10n] }),
    ]
    expect(allUnitsLanded(units)).toBe(false)
    expect(allUnitsLanded(units.map((u) => ({ ...u, landed: true })))).toBe(true)
  })

  // all units empty — nothing submittable, aggregate 0, never "landed".
  it("all-empty units aggregate to 0 with nothing to submit", () => {
    const units = [
      unit({ key: "account", kind: "account", candidateAmounts: [] }),
      unit({ key: "0xa", candidateAmounts: [] }),
    ]
    expect(aggregateExitTotal(units)).toBe(0n)
    // Empty units yield no payload, so nothing is ever published for them.
    expect(selectNextPayloadUnit(units, [])).toBeNull()
    expect(allUnitsLanded(units)).toBe(false)
  })

  // an empty escrow unit beside a nonempty one contributes nothing.
  it("an empty unit contributes nothing while its sibling stays exitable", () => {
    const units = [
      unit({ key: "0xclaimed", candidateAmounts: [] }),
      unit({ key: "0xlive", candidateAmounts: [10n] }),
    ]
    expect(aggregateExitTotal(units)).toBe(10n)
    expect(selectNextPayloadUnit(units, [])?.key).toBe("0xlive")
    expect(unitLanded(units[0])).toBe(false)
  })

  it("aggregateExitTotal sums candidate amounts across units", () => {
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

describe("rowsToFlip", () => {
  // empty units never flip — a zero-note discovery is ambiguous and the flip is monotonic.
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
    expect(
      rowsToFlip([
        unit({ key: "0xa" }),
        unit({ key: "account", kind: "account", candidateAmounts: [1n] }),
      ]),
    ).toEqual([])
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

describe("deposit units", () => {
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
    expect(depositOutcomeReason(depositUnit({ benign: true, transient: true }))).toBe(
      "already-claimed",
    )
  })

  it("no reason on a plain deposit or any non-deposit unit", () => {
    expect(depositOutcomeReason(depositUnit())).toBeUndefined()
    expect(depositOutcomeReason(unit({ kind: "escrow" }))).toBeUndefined()
  })
})

describe("classifyDepositBuildFailure", () => {
  it("routes a missing frozen-history membership witness to the unprocessed fallback", () => {
    expect(
      classifyDepositBuildFailure("No L1->L2 membership witness for deposit message 0x… at 0x…"),
    ).toBe("fallback-unprocessed")
  })

  it("routes the native oracle's missing-message wording to the unprocessed fallback", () => {
    expect(
      classifyDepositBuildFailure(
        "No L1 to L2 message found for message hash 0x0063056303df201ffe229dc5310159b9",
      ),
    ).toBe("fallback-unprocessed")
  })

  it("classifies known builder failures as already-claimed once nullifier evidence is confirmed", () => {
    expect(
      classifyDepositBuildFailure(
        "Could not compute low-nullifier witness for claim nullifier 0x…",
        true,
      ),
    ).toBe("already-claimed")
    expect(classifyDepositBuildFailure("Cannot prove nullifier non-inclusion", true)).toBe(
      "already-claimed",
    )
  })

  it("an unconfirmed claim-nullifier miss is transient — a pruned node is not evidence", () => {
    expect(
      classifyDepositBuildFailure(
        "Could not compute low-nullifier witness for claim nullifier 0x…",
      ),
    ).toBe("transient")
    expect(classifyDepositBuildFailure("Cannot prove nullifier non-inclusion", false)).toBe(
      "transient",
    )
  })

  it("positive claim-nullifier evidence is authoritative regardless of upstream wording", () => {
    expect(classifyDepositBuildFailure("Anchor block 0x… is not in archive 0x…")).toBe("transient")
    expect(classifyDepositBuildFailure("fetch failed")).toBe("transient")
    expect(classifyDepositBuildFailure("some reworded oxide failure", true)).toBe("already-claimed")
  })

  it("membership-witness escalation wins over the benign patterns (precedence pin)", () => {
    expect(
      classifyDepositBuildFailure(
        "No L1->L2 membership witness: could not compute low-nullifier witness for 0x…",
        true,
      ),
    ).toBe("fallback-unprocessed")
  })
})

describe("batchIndexFromSpent (L1-operation batch identity)", () => {
  const MAX = 10

  it("stays on batch 0 while nothing has executed, so a retry reuses its key", () => {
    expect(batchIndexFromSpent(Array(25).fill(false), MAX)).toBe(0)
  })

  it("advances only once a full slice has executed", () => {
    expect(batchIndexFromSpent([...Array(9).fill(true), ...Array(16).fill(false)], MAX)).toBe(0)
    expect(batchIndexFromSpent([...Array(10).fill(true), ...Array(15).fill(false)], MAX)).toBe(1)
    expect(batchIndexFromSpent([...Array(20).fill(true), ...Array(5).fill(false)], MAX)).toBe(2)
  })

  it("rejects a nonsensical cap rather than dividing by zero", () => {
    expect(() => batchIndexFromSpent([true], 0)).toThrow(/positive/)
  })
})

describe("selectNotesByNullifier (rebuild selects an exact persisted set)", () => {
  const candidates = [
    { note: "n0", nullifier: "0xa" },
    { note: "n1", nullifier: "0xb" },
    { note: "n2", nullifier: "0xc" },
  ]

  it("re-selects exactly the persisted set, independent of enumeration order", () => {
    expect(selectNotesByNullifier(candidates, ["0xc", "0xa"])).toEqual(["n0", "n2"])
  })

  it("throws when a persisted nullifier no longer matches a candidate", () => {
    // Proving a smaller slice under the original batch's key would silently rebuild a
    // different operation, so a partial match must fail rather than degrade.
    expect(() => selectNotesByNullifier(candidates, ["0xa", "0xmissing"])).toThrow(/matched/)
  })
})

describe("selectNextPayloadUnit (caller-owned batch gating)", () => {
  const u = (key: string, amounts: bigint[] = [1n]) => ({ key, candidateAmounts: amounts })

  it("skips units with an operation in flight and takes the next one", () => {
    const units = [u("account"), u("0xa"), u("0xb")]
    expect(selectNextPayloadUnit(units, ["account"])?.key).toBe("0xa")
    expect(selectNextPayloadUnit(units, ["account", "0xa"])?.key).toBe("0xb")
  })

  it("gates per unit, so one waiting unit does not stall the rest", () => {
    expect(selectNextPayloadUnit([u("account"), u("0xa")], ["account"])?.key).toBe("0xa")
  })

  it("skips empty units and reports exhaustion as null", () => {
    expect(selectNextPayloadUnit([u("0xempty", [])], [])).toBeNull()
    expect(selectNextPayloadUnit([u("account")], ["account"])).toBeNull()
  })

  // Agrees with selectUnitsToSubmit: benign/transient deposits mask empty here too.
  it("skips benign and transient deposit units", () => {
    const units = [
      { ...u("0xsipa:1"), benign: true },
      { ...u("0xsipa:2"), transient: true },
      u("0xsipa:3"),
    ]
    expect(selectNextPayloadUnit(units, [])?.key).toBe("0xsipa:3")
    expect(selectNextPayloadUnit(units.slice(0, 2), [])).toBeNull()
  })
})
