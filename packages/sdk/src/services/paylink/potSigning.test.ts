import { describe, expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Point } from "@aztec/foundation/curves/grumpkin"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import {
  buildPotSignatures,
  canonicalHash,
  computePotApprovalMessage,
  computePotJoinMessage,
  computePayoutTicketMessage,
  computePotMemoHash,
  computePotOutFields,
  computePotProposalHash,
  computePotProposalHashFields,
  computeSplitImmutablesHash,
  computeSplitMembersHash,
  decodePotPubkey,
  decodePotSignature,
  derivePotSigningKey,
  derivePotSigningPubkey,
  encodePotPubkey,
  encodePotSignature,
  newPotProposal,
  packSplitConfigData,
  padSplitSignerPubkeys,
  potProposalFromWire,
  potProposalNullifier,
  potProposalProblem,
  potProposalToWire,
  potTerminalNullifier,
  computePotKeyBindingMessage,
  signPotJoin,
  signPotKeyBinding,
  signPotProposal,
  verifyOver,
  verifyPotJoin,
  verifyPotKeyBinding,
  verifyPayoutTicket,
  verifyPotSignature,
  POT_SHARE_CAP,
  type PotProposal,
} from "./potSigning.js"

const fieldHex = (v: bigint) => `0x${v.toString(16).padStart(64, "0")}`

// pnpm test src/services/paylink/potSigning.test.ts

const CHAIN = { chainId: new Fr(31337n), version: new Fr(1n) }

// sha256 over the length-prefixed parts, truncated to 31 bytes (computed independently in Python).
const POT_KEY_BINDING_VECTOR = "0x0080ac347baf6bb0b762433ed04c20cc242f581429c7ef977fcb77326251fdfd"

// Pinned in libs/split_link_note/src/test.nr, produced by packages/contracts/scripts/pot-vectors.ts.
const VEC = {
  pot: AztecAddress.fromBigIntUnsafe(0x1234n),
  salt: new Fr(0x5a17n),
  validUntil: 1790000000n,
  memoHash: new Fr(0x6d656d6fn),
  supersedes: new Fr(0xabcdn),
  meta: [1n, 2n, 3n, 4n, 5n, 6n, 7n].map((v) => new Fr(v)),
  pks: [
    [
      "0x0763b9280ea548fd4c51aa177f5575494b4c54966e3c7c12cbbdd5206d020671",
      "0x16411ef8119daf367f44d67370d294964a7f8913057e0dc86b4564ecd6ac02b5",
    ],
    [
      "0x0c4020a2f4a3d44b1c4ed08e3e6155fa9a78154f5e2e5f8b29c69a1073e386fb",
      "0x0268f0b8f765135cdd2b41d4b2b6edf0c895be0c928e3a33cce66efb90420c66",
    ],
    [
      "0x046563cec84c3b7fcc7c4e4894fba28a0245edadcdf26987525be186ac746bd5",
      "0x260f0d842b5e759c809c4cc926ffec5f06e81beba74608ec602820d087735ba9",
    ],
  ].map(([x, y]) => new Point(Fr.fromString(x!), Fr.fromString(y!))),
  hashes: {
    PAY: "0x009041ca12432e0c68b308050a2c809af902266e15b1c5d2ec942b6daff6e03d",
    PAY_OUT: "0x0d9d4b0c711eb87a7edfc007e41521f05a2b58ca77a7aa720d8d60e76b4c4adc",
    CLOSE: "0x0f2f0772915bdf19db80640d8019d83f8595e253b3cf39b71d74260ac3b8fa96",
    REFUND: "0x018eda3ba1772d436050b645128ee1370430ffda4934b5589ca34176dbed4a84",
    SWEEP: "0x0bdf067f194235ccf28aab97c005e94feb79475149e220fa5da303c356273672",
    CANCEL: "0x22585976d67841c3f0583208f4cad78d5a4acf409bf92b3e16a3b2e05aaac31d",
  },
  sigs: {
    PAY: [
      [
        "0x1902fcaf900fe4468b1b03cdf7727d42",
        "0x20aff645024f4c8d7b1f912a3383685e",
        "0xe44e4eb6d424deb7c846778acec36ea1",
        "0x09caa1a6e95e8f9b5caf490c9fc2cb47",
      ],
      [
        "0x055b0683d35092a1194109ea418d12a6",
        "0x0684f3153c1fd374a177f87e12cf7a5f",
        "0xb930f55bfdf1ff9d3aa97667c6ef611c",
        "0x161aaaa228758c32ff95aec72ab945ca",
      ],
      [
        "0x3c625ae5ff0cb5f9da03d32342f2a0db",
        "0x299ab88f526ad38d0a16bf99257588bb",
        "0xb67f6099aaadd7f24117dac5e82dffb2",
        "0x234b9c9f0b41fbdca2be376cb10cba8a",
      ],
    ],
    PAY_OUT: [
      "0x610b40ac6ea96fccc5302b3e08b8f987",
      "0x04145b3d25a045dd25adb5ca656ab4e2",
      "0x4f1abd0d9e4fcaac8ff2f6b4a2d393c1",
      "0x10472250735707182f9b39ecc9076121",
    ],
    CLOSE: [
      "0xeea2269acb139d5a174f4f145be8c47f",
      "0x034886130ddd3d859b1b6da46d367304",
      "0xddb7e63ec47457ca8f2322eb2ec6765f",
      "0x07c2ef9a6d0a1c3d0f408e750c8e0f84",
    ],
    REFUND: [
      "0x189481a3e523e5b61b93d707416927cb",
      "0x0d6f281bfdcee7e623aeca46b1da4824",
      "0x239054ab6e9a6f1a76497b09b7b98219",
      "0x27c5cba95189eaa07519aa4899caf068",
    ],
    SWEEP: [
      "0xd78ae3d5ec5f24c9755bb75fc496564f",
      "0x22a7dac5837bb67c3a30245fc1b8bc7c",
      "0x9382c8e96e4b9b8bf7d7894c3fb3d609",
      "0x0aa168c1ff3cd386e1d8baf3d781318a",
    ],
    CANCEL: [
      "0x2288211def7d0e8ef4fa6ea85286c4b6",
      "0x18c429f5c47020c9e0d697863dfa5e49",
      "0xc318d121e26090a9bc1ba179760f78db",
      "0x1cfd5d2b2f302ec7e5bd6b18661892df",
    ],
  },
  ticket: {
    message: "0x0236413a8ea116ebb954c63da2b0aad9ab00e45e858fa18184ba07e02a2b8438",
    sig: [
      "0x6ed90128294f9936e0c677e2dfa9ec3a",
      "0x1f000e364c94d11e153330d1e2fe5e4d",
      "0xce9350d906c51d963a73c9d6ca0f841f",
      "0x260e063c642573cecd989713dc5abd53",
    ],
  },
}

/** `[s.lo, s.hi, e.lo, e.hi]` limbs as the `encodePotSignature` wire form. */
function sigFromLimbs(limbs: string[]): string {
  const [slo, shi, elo, ehi] = limbs.map((l) => BigInt(l))
  const s = (shi! << 128n) | slo!
  const e = (ehi! << 128n) | elo!
  return `0x${s.toString(16).padStart(64, "0")}${e.toString(16).padStart(64, "0")}`
}

const addr = (v: bigint) => AztecAddress.fromBigIntUnsafe(v)
const eth = (v: bigint) => EthAddress.fromString(`0x${v.toString(16).padStart(40, "0")}`)
const pad = (values: bigint[], n = 3) => [
  ...values,
  ...Array.from({ length: n - values.length }, () => 0n),
]

function vectorProposal(partial: Partial<PotProposal> & Pick<PotProposal, "action">): PotProposal {
  return newPotProposal(partial.action, 3, {
    salt: VEC.salt,
    validUntil: VEC.validUntil,
    ...partial,
  })
}

const VECTOR_PROPOSALS: Record<Exclude<keyof typeof VEC.hashes, "PAY">, PotProposal> = {
  PAY_OUT: vectorProposal({
    action: "pay",
    debits: [600n, 400n, 0n],
    out: { l1Executor: eth(0xabn), userPayloadHash: new Fr(0x77n), amount: 1000n, meta: VEC.meta },
  }),
  CLOSE: vectorProposal({
    action: "close",
    legs: [{ to: addr(0x2000n), amount: 50n }],
    shares: [500n, 300n, 150n],
    slotsTotal: 1000n,
  }),
  REFUND: vectorProposal({ action: "refund", shares: [0n, 40n, 0n], slotsTotal: 700n }),
  SWEEP: vectorProposal({
    action: "sweep",
    legs: [{ to: addr(0x101n), amount: 9n }],
    shares: [7n, 8n, 0n],
    slotsTotal: 15n,
  }),
  CANCEL: vectorProposal({ action: "cancel", supersedes: VEC.supersedes }),
}

describe("potSigning", () => {
  it("derives a stable per-account key and pubkey from the master secret", async () => {
    const master = Fr.random()
    expect(derivePotSigningKey(master).equals(derivePotSigningKey(master))).toBe(true)
    expect(derivePotSigningKey(master).equals(derivePotSigningKey(Fr.random()))).toBe(false)
    const pk = await derivePotSigningPubkey(master)
    expect(decodePotPubkey(encodePotPubkey(pk)).equals(pk)).toBe(true)
    expect(encodePotPubkey(pk)).toMatch(/^0x[0-9a-f]{128}$/)
  })

  it("mirrors the noir pot-approval message: Poseidon2([4814, pot, chain, version, proposal])", async () => {
    const pot = await AztecAddress.random()
    const proposalHash = VEC.hashes.CLOSE
    const msg = computePotApprovalMessage({ potAddress: pot, ...CHAIN, proposalHash })
    const expected = poseidon2Hash([4814n, pot.toBigInt(), 31337n, 1n, BigInt(proposalHash)])
    expect(msg.toBigInt()).toBe(expected)
  })

  describe("noir vectors", () => {
    it("reproduces the PAY hash field for field and verifies its three signatures", async () => {
      const hash = computePotProposalHashFields({
        action: 1,
        salt: VEC.salt,
        validUntil: VEC.validUntil,
        memoHash: VEC.memoHash,
        supersedes: Fr.ZERO,
        recipients: [addr(0x2000n), addr(0x2001n)],
        legAmounts: [300n, 200n],
        shares: pad([], 10),
        debits: pad([100n, 100n, 50n], 10),
        out: [Fr.ZERO, Fr.ZERO, Fr.ZERO, Fr.ZERO],
        slotsTotal: 0n,
        approvedActions: 0,
      })
      expect(hash).toBe(VEC.hashes.PAY)
      const msg = computePotApprovalMessage({ potAddress: VEC.pot, ...CHAIN, proposalHash: hash })
      for (const [i, limbs] of VEC.sigs.PAY.entries()) {
        expect(await verifyOver(VEC.pks[i]!, sigFromLimbs(limbs), () => msg)).toBe(true)
        expect(await verifyOver(VEC.pks[(i + 1) % 3]!, sigFromLimbs(limbs), () => msg)).toBe(false)
      }
    })

    it.each(Object.entries(VECTOR_PROPOSALS))(
      "reproduces the %s hash and verifies its signature",
      async (name, proposal) => {
        const key = name as keyof typeof VECTOR_PROPOSALS
        expect(computePotProposalHash(proposal)).toBe(VEC.hashes[key])
        const signature = sigFromLimbs(VEC.sigs[key])
        const verify = (p: PotProposal) =>
          verifyPotSignature({
            pubkey: VEC.pks[0]!,
            potAddress: VEC.pot,
            ...CHAIN,
            proposal: p,
            signature,
          })
        expect(await verify(proposal)).toBe(true)
        expect(await verify({ ...proposal, salt: new Fr(0x5a18n) })).toBe(false)
      },
    )

    it("never verifies an approval as another action", async () => {
      const signature = sigFromLimbs(VEC.sigs.REFUND)
      const asClose = { ...VECTOR_PROPOSALS.REFUND, action: "close" as const }
      expect(
        await verifyPotSignature({
          pubkey: VEC.pks[0]!,
          potAddress: VEC.pot,
          ...CHAIN,
          proposal: asClose,
          signature,
        }),
      ).toBe(false)
    })

    it("binds the action count above the slot sum, as `seen_state` packs them", () => {
      const close = VECTOR_PROPOSALS.CLOSE
      expect(computePotProposalHash({ ...close, approvedActions: 0 })).toBe(VEC.hashes.CLOSE)
      const later = { ...close, approvedActions: 2 }
      const asSlotSum = { ...close, slotsTotal: close.slotsTotal + (2n << 128n) }
      expect(computePotProposalHash(later)).not.toBe(VEC.hashes.CLOSE)
      expect(computePotProposalHash(later)).toBe(computePotProposalHash(asSlotSum))
    })

    it("binds the out leg and the slot sum", () => {
      const out = VECTOR_PROPOSALS.PAY_OUT
      for (const changed of [
        { ...out, out: { ...out.out!, amount: 999n } },
        { ...out, out: { ...out.out!, l1Executor: eth(0xacn) } },
        { ...out, out: { ...out.out!, userPayloadHash: new Fr(0x78n) } },
        { ...out, out: { ...out.out!, meta: [...VEC.meta].reverse() } },
      ]) {
        expect(computePotProposalHash(changed)).not.toBe(VEC.hashes.PAY_OUT)
      }
      expect(computePotProposalHash({ ...VECTOR_PROPOSALS.CLOSE, slotsTotal: 1001n })).not.toBe(
        VEC.hashes.CLOSE,
      )
      // A zero-amount out leg hashes as none, as `out_fields` does.
      expect(computePotOutFields({ ...out.out!, amount: 0n }).every((f) => f.isZero())).toBe(true)
      expect(computePotOutFields(out.out)[3]!.toString()).toBe(
        "0x16f929bc0d216df4b05bdc44222463edf2b9791bd949ab926eebda06a502d238",
      )
    })

    it("reproduces the payout ticket vector and its slot 1 signature", async () => {
      const ticket = {
        potAddress: VEC.pot,
        ...CHAIN,
        slot: 1,
        l1Executor: eth(0xabn),
        userPayloadHash: new Fr(0x77n),
        minOut: 900n,
        validUntil: VEC.validUntil,
      }
      expect(computePayoutTicketMessage(ticket).toString()).toBe(VEC.ticket.message)
      const signature = sigFromLimbs(VEC.ticket.sig)
      expect(await verifyPayoutTicket({ ...ticket, pubkey: VEC.pks[1]!, signature })).toBe(true)
      expect(await verifyPayoutTicket({ ...ticket, pubkey: VEC.pks[0]!, signature })).toBe(false)
      expect(await verifyPayoutTicket({ ...ticket, slot: 0, pubkey: VEC.pks[1]!, signature })).toBe(
        false,
      )
    })
  })

  it("signs and verifies a proposal; wrong pot, chain, any field, or key fail", async () => {
    const master = Fr.random()
    const pubkey = await derivePotSigningPubkey(master)
    const potAddress = await AztecAddress.random()
    const proposal = newPotProposal("pay", 2, {
      legs: [{ to: await AztecAddress.random(), amount: 250n }],
      debits: [125n, 125n],
      memo: "dinner",
    })
    const { signature, proposalHash } = await signPotProposal({
      masterSecret: master,
      potAddress,
      ...CHAIN,
      proposal,
    })
    expect(proposalHash).toBe(computePotProposalHash(proposal))
    expect(signature).toMatch(/^0x[0-9a-f]{128}$/)
    const ok = (over: Partial<Parameters<typeof verifyPotSignature>[0]>) =>
      verifyPotSignature({ pubkey, potAddress, ...CHAIN, proposal, signature, ...over })
    expect(await ok({})).toBe(true)
    expect(await ok({ pubkey: encodePotPubkey(pubkey) })).toBe(true)
    expect(await ok({ potAddress: await AztecAddress.random() })).toBe(false)
    expect(await ok({ chainId: new Fr(1n) })).toBe(false)
    expect(await ok({ version: new Fr(2n) })).toBe(false)
    expect(await ok({ proposal: { ...proposal, debits: [126n, 124n] } })).toBe(false)
    expect(await ok({ proposal: { ...proposal, memo: "lunch" } })).toBe(false)
    expect(await ok({ proposal: { ...proposal, validUntil: proposal.validUntil + 1n } })).toBe(
      false,
    )
    expect(await ok({ proposal: { ...proposal, supersedes: Fr.random() } })).toBe(false)
    expect(await ok({ proposal: { ...proposal, legs: [] } })).toBe(false)
    expect(await ok({ pubkey: await derivePotSigningPubkey(Fr.random()) })).toBe(false)
    expect(await ok({ signature: "0xzz" })).toBe(false)
  })

  it("hashes legs in order", () => {
    const [a, b] = [addr(1n), addr(2n)]
    const p = newPotProposal("pay", 2, {
      legs: [
        { to: a, amount: 1n },
        { to: b, amount: 2n },
      ],
    })
    const swapped = { ...p, legs: [p.legs[1]!, p.legs[0]!] }
    expect(computePotProposalHash(p)).not.toBe(computePotProposalHash(swapped))
  })

  it("derives memo_hash from the memo or a settle binding; a cancel hashes 0", () => {
    const base = newPotProposal("close", 2)
    expect(computePotMemoHash(base).isZero()).toBe(true)
    expect(computePotMemoHash({ ...base, memo: "a" }).isZero()).toBe(false)
    const settles = { groupId: "g1", round: "r1" }
    expect(computePotMemoHash({ ...base, settles })).toEqual(
      canonicalHash("obsidion/pot-settles-round:1", ["g1", "r1"]),
    )
    expect(computePotMemoHash({ ...newPotProposal("cancel", 2), memo: "x" }).isZero()).toBe(true)
  })

  it("names what is wrong with a proposal", () => {
    const leg = { to: addr(5n), amount: 1n }
    const problem = (p: PotProposal, n = 2) => potProposalProblem(p, n)
    expect(problem(newPotProposal("pay", 2, { legs: [leg] }))).toBeNull()
    expect(problem(newPotProposal("pay", 2))).toMatch(/recipient/)
    expect(problem(newPotProposal("pay", 2, { legs: [leg, leg, leg] }))).toMatch(/legs/)
    expect(problem(newPotProposal("pay", 2, { legs: [leg] }), 3)).toMatch(/one share/)
    expect(problem(newPotProposal("refund", 2, { legs: [leg] }))).toMatch(/members only/)
    expect(problem(newPotProposal("refund", 2))).toBeNull()
    expect(problem(newPotProposal("close", 2))).toMatch(/nothing to pay/)
    expect(problem(newPotProposal("close", 2, { shares: [1n, 0n], debits: [1n, 0n] }))).toMatch(
      /debits/,
    )
    expect(problem(newPotProposal("cancel", 2))).toMatch(/nothing to cancel/)
    const out = { l1Executor: eth(0xabn), userPayloadHash: new Fr(1n), amount: 10n, meta: VEC.meta }
    expect(problem(newPotProposal("pay", 2, { out, debits: [6n, 4n] }))).toBeNull()
    expect(problem(newPotProposal("pay", 2, { out, debits: [6n, 3n] }))).toMatch(/debits/)
    expect(problem(newPotProposal("pay", 2, { out, legs: [leg], debits: [6n, 4n] }))).toMatch(
      /no legs/,
    )
    expect(
      problem(newPotProposal("pay", 2, { out: { ...out, amount: POT_SHARE_CAP + 1n } })),
    ).toMatch(/share cap/)
    expect(problem(newPotProposal("refund", 2, { out }))).toMatch(/burns/)
    expect(problem(newPotProposal("close", 2, { out }))).toBeNull()
    expect(problem(newPotProposal("pay", 2, { legs: [leg], slotsTotal: 5n }))).toMatch(/binds/)
    expect(problem(newPotProposal("pay", 2, { legs: [leg], approvedActions: 1 }))).toMatch(/binds/)
    expect(problem(newPotProposal("refund", 2, { approvedActions: 1.5 }))).toMatch(/action count/)
    expect(problem({ ...newPotProposal("refund", 2), action: "savings-in" as never })).toMatch(
      /unknown action/,
    )
    expect(
      problem(newPotProposal("pay", 2, { legs: [leg], settles: { groupId: "g", round: "r" } })),
    ).toMatch(/settles/)
    expect(problem(newPotProposal("close", 2, { shares: [1n, 1n], memo: "x".repeat(49) }))).toMatch(
      /memo/,
    )
  })

  it("round-trips the wire form", () => {
    for (const proposal of [
      ...Object.values(VECTOR_PROPOSALS),
      newPotProposal("close", 3, {
        shares: [1n, 2n, 3n],
        memo: "trip",
        settles: undefined,
      }),
      newPotProposal("close", 2, {
        shares: [1n, 1n],
        slotsTotal: 2n,
        approvedActions: 3,
        settles: { groupId: "g", round: "7" },
      }),
    ]) {
      const back = potProposalFromWire(JSON.parse(JSON.stringify(potProposalToWire(proposal))))
      expect(computePotProposalHash(back)).toBe(computePotProposalHash(proposal))
    }
  })

  it("carries credits on the wire without hashing them", () => {
    const credits = [
      { memberIndex: 0, leafIndex: 7n, amount: 5n },
      { memberIndex: 2, leafIndex: 9n, amount: 6n },
    ]
    const close = newPotProposal("close", 3, { shares: [1n, 2n, 3n], slotsTotal: 17n })
    const withCredits = { ...close, credits }
    expect(computePotProposalHash(withCredits)).toBe(computePotProposalHash(close))
    const back = potProposalFromWire(JSON.parse(JSON.stringify(potProposalToWire(withCredits))))
    expect(back.credits).toEqual(credits)
    expect(potProposalToWire(close).credits).toBeUndefined()
  })

  it("names what is wrong with a proposal's credits", () => {
    const close = newPotProposal("close", 3, { shares: [1n, 0n, 0n] })
    const arrival = { memberIndex: 0, leafIndex: 1n, amount: 5n }
    expect(potProposalProblem({ ...close, credits: [arrival] }, 3)).toBeNull()
    expect(potProposalProblem({ ...close, credits: [{ ...arrival, memberIndex: 3 }] }, 3)).toBe(
      "malformed credit",
    )
    expect(potProposalProblem({ ...close, credits: [arrival, arrival] }, 3)).toBe(
      "a credit listed twice",
    )
    const cancel = newPotProposal("cancel", 3, { supersedes: Fr.random() })
    expect(potProposalProblem({ ...cancel, credits: [arrival] }, 3)).toBe(
      "a cancel credits nothing",
    )
  })

  it("keeps proposal and terminal nullifiers in disjoint domains", () => {
    const nhk = Fr.random()
    const hash = VEC.hashes.CLOSE
    expect(potProposalNullifier(hash, nhk).toBigInt()).toBe(
      poseidon2Hash([4820n, BigInt(hash), nhk.toBigInt()]),
    )
    expect(potTerminalNullifier("close", nhk).toBigInt()).toBe(
      poseidon2Hash([4821n, 2n, nhk.toBigInt()]),
    )
    expect(potTerminalNullifier("refund", nhk).equals(potTerminalNullifier("close", nhk))).toBe(
      false,
    )
    expect(potProposalNullifier(new Fr(2n), nhk).equals(potTerminalNullifier("close", nhk))).toBe(
      false,
    )
  })

  it("signs a join attestation bound to pot, slot, member and L1 account", async () => {
    const master = Fr.random()
    const pubkey = await derivePotSigningPubkey(master)
    const input = {
      potAddress: await AztecAddress.random(),
      ...CHAIN,
      memberIndex: 1,
      member: await AztecAddress.random(),
      l1Account: eth(0xbeefn),
    }
    expect(computePotJoinMessage(input).toBigInt()).toBe(
      poseidon2Hash([
        4822n,
        input.potAddress.toBigInt(),
        31337n,
        1n,
        1n,
        input.member.toBigInt(),
        0xbeefn,
      ]),
    )
    const signature = await signPotJoin({ ...input, masterSecret: master })
    expect(await verifyPotJoin({ ...input, pubkey, signature })).toBe(true)
    expect(await verifyPotJoin({ ...input, memberIndex: 2, pubkey, signature })).toBe(false)
    expect(await verifyPotJoin({ ...input, l1Account: eth(0xbeeen), pubkey, signature })).toBe(
      false,
    )
    expect(
      await verifyPotJoin({ ...input, potAddress: await AztecAddress.random(), pubkey, signature }),
    ).toBe(false)
  })

  describe("published pot key binding", () => {
    const BOOTSTRAP = "0x00000000000000000000000000000000000000Bb"

    it("pins the binding message", () => {
      expect(computePotKeyBindingMessage({ chainId: 31337, bootstrap: BOOTSTRAP }).toString()).toBe(
        POT_KEY_BINDING_VECTOR,
      )
      // The bootstrap is read lowercased and the chain id as decimal, whatever form they arrive in.
      expect(
        computePotKeyBindingMessage({ chainId: 31337n, bootstrap: BOOTSTRAP.toLowerCase() }),
      ).toEqual(computePotKeyBindingMessage({ chainId: "31337", bootstrap: BOOTSTRAP }))
    })

    it("verifies only for the same chain, bootstrap and key", async () => {
      const master = Fr.random()
      const pubkey = encodePotPubkey(await derivePotSigningPubkey(master))
      const input = { chainId: 31337, bootstrap: BOOTSTRAP }
      const signature = await signPotKeyBinding({ ...input, masterSecret: master })
      expect(await verifyPotKeyBinding({ ...input, pubkey, signature })).toBe(true)
      expect(await verifyPotKeyBinding({ ...input, chainId: 1, pubkey, signature })).toBe(false)
      expect(
        await verifyPotKeyBinding({
          ...input,
          bootstrap: `0x${"cc".repeat(20)}`,
          pubkey,
          signature,
        }),
      ).toBe(false)
      const other = encodePotPubkey(await derivePotSigningPubkey(Fr.random()))
      expect(await verifyPotKeyBinding({ ...input, pubkey: other, signature })).toBe(false)
    })

    it("refuses malformed signatures and keys off the curve", async () => {
      const master = Fr.random()
      const pubkey = encodePotPubkey(await derivePotSigningPubkey(master))
      const input = { chainId: 31337, bootstrap: BOOTSTRAP }
      const signature = await signPotKeyBinding({ ...input, masterSecret: master })
      expect(await verifyPotKeyBinding({ ...input, pubkey, signature: "0x1234" })).toBe(false)
      expect(
        await verifyPotKeyBinding({ ...input, pubkey, signature: `0x${"00".repeat(64)}` }),
      ).toBe(false)
      expect(await verifyPotKeyBinding({ ...input, pubkey: "0xnotakey", signature })).toBe(false)
      const offCurve = `0x${"00".repeat(31)}01${"00".repeat(31)}01`
      expect(await verifyPotKeyBinding({ ...input, pubkey: offCurve, signature })).toBe(false)
      expect(
        await verifyPotKeyBinding({ ...input, pubkey: `0x${"00".repeat(64)}`, signature }),
      ).toBe(false)
    })
  })

  it("round-trips the signature encoding and lays limbs into the calldata", async () => {
    const master = Fr.random()
    const { signature } = await signPotProposal({
      masterSecret: master,
      potAddress: await AztecAddress.random(),
      ...CHAIN,
      proposal: newPotProposal("refund", 2),
    })
    const decoded = decodePotSignature(signature)
    expect(encodePotSignature(decoded)).toBe(signature)
    const rows = buildPotSignatures(3, [{ memberIndex: 1, signature }])
    expect(rows).toHaveLength(10)
    expect(rows[0]!.every((f) => f.isZero())).toBe(true)
    expect(rows[1]).toEqual([...decoded.toLimbFields()])
    expect(rows[2]!.every((f) => f.isZero())).toBe(true)
    expect(() => buildPotSignatures(3, [{ memberIndex: 3, signature }])).toThrow(
      /outside the roster/,
    )
    expect(() => decodePotSignature("0x1234")).toThrow(/malformed/)
  })

  it("pads signer pubkeys to the 10-wide coordinate arrays", async () => {
    const pks = await Promise.all([Fr.random(), Fr.random()].map(derivePotSigningPubkey))
    const { x, y } = padSplitSignerPubkeys(pks)
    expect(x).toHaveLength(10)
    expect(y).toHaveLength(10)
    expect(x[1]!.equals(pks[1]!.x) && y[1]!.equals(pks[1]!.y)).toBe(true)
    expect(x[2]!.isZero() && y[9]!.isZero()).toBe(true)
  })

  it("commits the token, the arrival portal and a refund date of 0 into the immutables", async () => {
    const members = [await AztecAddress.random(), await AztecAddress.random()]
    const pks = await Promise.all([Fr.random(), Fr.random()].map(derivePotSigningPubkey))
    const config = packSplitConfigData({
      mode: "multisig",
      threshold: 2,
      memberCount: 2,
      expiresAt: 0n,
    })
    expect(config.toBigInt()).toBe((2n << 72n) + (2n << 64n))
    const token = await AztecAddress.random()
    const portal = eth(0xbeefn)
    const hash = computeSplitImmutablesHash(members, pks, config, token, portal)
    expect(hash.toBigInt()).toBe(
      poseidon2Hash([
        4826n,
        computeSplitMembersHash(members, pks).toBigInt(),
        config.toBigInt(),
        token.toBigInt(),
        0xbeefn,
      ]),
    )
    expect(
      computeSplitImmutablesHash(members, pks, config, token, EthAddress.ZERO).equals(hash),
    ).toBe(false)
    // The noir vector: members hash 1, config 2, token 0x3000, portal 0xbeef.
    expect(fieldHex(poseidon2Hash([4826n, 1n, 2n, 0x3000n, 0xbeefn]))).toBe(
      "0x255583a99371d8b95400ee9bee05aac0df892ff70add7335c3ae9a6b26ae04a9",
    )
  })
})
