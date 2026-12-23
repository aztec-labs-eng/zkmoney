import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { FunctionCall, FunctionSelector, FunctionType } from "@aztec-labs/stdlib/abi"
import { describe, expect, it } from "vitest"
import type { ContractService } from "@obsidion/contracts"

import {
  CLAIM_FPC_POLICY_DEPTH,
  CLAIM_FPC_POLICY_LEAVES,
  KIND_BY_ADDRESS,
  KIND_BY_CLASS,
  KIND_BY_SELF,
  KIND_BY_ANY,
  KIND_RELAY,
  type ClaimFpcRailTerms,
  type ClaimFpcWhitelistEntry,
  buildClaimFpcPolicy,
  claimFpcPolicyMerkleProofsForCalls,
  claimFpcPolicySponsorsAnyCall,
  claimFpcPolicyMerkleRoot,
  nameClaimNonce,
  parseClaimFpcPolicyManifest,
  railByName,
  serializeClaimFpcPolicyManifest,
} from "../../../src/feePaymentMethod/claimFpc/claimSponsoredCall.js"
import { loadClaimFpcPolicy } from "../../../src/services/claimFpc/claimSponsor.js"
import { buildSponsoredCallBatch } from "../../../src/feePaymentMethod/claimFpc/sponsoredCall.js"

const LEDGER = AztecAddress.fromFieldUnsafe(new Fr(0x1ed9e4n))
const FPC = AztecAddress.fromFieldUnsafe(new Fr(0xf0cn))

const BY_ADDRESS = {
  kind: KIND_BY_ADDRESS,
  target: new Fr(0x101n),
  selector: new Fr(0x201n),
  max_gas_limit: 0n,
}
const RELAY = {
  kind: KIND_RELAY,
  target: new Fr(0x102n),
  selector: new Fr(0x202n),
  max_gas_limit: 12n,
}
const BY_SELF = {
  kind: KIND_BY_SELF,
  target: Fr.ZERO,
  selector: new Fr(0x203n),
  max_gas_limit: 0n,
}
const BY_CLASS = {
  kind: KIND_BY_CLASS,
  target: new Fr(0x104n),
  selector: new Fr(0x204n),
  max_gas_limit: 0n,
}
const BY_ANY = { kind: KIND_BY_ANY, target: Fr.ZERO, selector: Fr.ZERO, max_gas_limit: 0n }
const entries = [BY_ADDRESS, RELAY, BY_SELF, BY_CLASS]

/** Two rails' terms, apart in every field so a swapped one shows. */
const STRICT_TERMS: ClaimFpcRailTerms = {
  allowance: 500n * 10n ** 18n,
  refillPeriod: 2_592_000n,
  maxAztecPerGas: 10n ** 15n,
  maxPriorityAztecPerGas: 2n * 10n ** 14n,
  maxRelayTip: 50n * 10n ** 18n,
  maxLatencyTip: 0n,
}
const OPEN_TERMS: ClaimFpcRailTerms = {
  allowance: 12_000n * 10n ** 18n,
  refillPeriod: 86_400n,
  maxAztecPerGas: 3n * 10n ** 15n,
  maxPriorityAztecPerGas: 4n * 10n ** 14n,
  maxRelayTip: 1_000n * 10n ** 18n,
  maxLatencyTip: 300n * 10n ** 18n,
}

const policyOf = (policyEntries: ClaimFpcWhitelistEntry[]) =>
  buildClaimFpcPolicy(policyEntries, LEDGER)

async function twoRailManifest() {
  return serializeClaimFpcPolicyManifest([
    {
      name: "registration",
      gate: "registration",
      policy: await policyOf([BY_ADDRESS]),
      ...STRICT_TERMS,
    },
    { name: "registered", gate: "nameClaim", policy: await policyOf([BY_ANY]), ...OPEN_TERMS },
  ])
}

async function expectedRails() {
  return [
    {
      railId: 0,
      name: "registration",
      gate: "registration",
      policy: await policyOf([BY_ADDRESS]),
      ...STRICT_TERMS,
    },
    {
      railId: 1,
      name: "registered",
      gate: "nameClaim",
      policy: await policyOf([BY_ANY]),
      ...OPEN_TERMS,
    },
  ]
}

function call(to: Fr, selector: Fr, type = FunctionType.PRIVATE): FunctionCall {
  return FunctionCall.from({
    name: "test",
    to: AztecAddress.fromFieldUnsafe(to),
    selector: FunctionSelector.fromField(selector),
    type,
    isStatic: false,
    hideMsgSender: false,
    args: [],
  })
}

describe("ClaimFPC Merkle policy", () => {
  it("commits every entry into a fixed 64-leaf tree", async () => {
    const policy = await policyOf(entries)

    expect(CLAIM_FPC_POLICY_DEPTH).toBe(6)
    expect(CLAIM_FPC_POLICY_LEAVES).toBe(64)
    expect(policy.witnesses.map(({ entry }) => entry)).toEqual(entries)
    expect(policy.relayLedger).toEqual(LEDGER)

    for (let index = 0; index < entries.length; index++) {
      const witness = policy.witnesses[index]!
      expect(witness.leaf_index).toBe(index)
      expect(witness.sibling_path).toHaveLength(CLAIM_FPC_POLICY_DEPTH)
      expect(await claimFpcPolicyMerkleRoot(witness)).toEqual(policy.root)
    }
  })

  it("hashes leaf 1 to the literals the Noir policy test pins", async () => {
    // The other half of the pair is `policy_root_matches_typescript_builder` in
    // claim_fpc/src/config.nr, which hardcodes this same leaf-1 vector.
    const witness = (await policyOf(entries)).witnesses[1]!

    expect(witness.entry).toEqual(RELAY)
    expect(witness.leaf_index).toBe(1)
    expect(witness.sibling_path.map((sibling) => sibling.toString())).toEqual([
      "0x146b036c2df2d9521ffea2b656c2a4870d69227b54e78866c7236ac121876dfb",
      "0x1e7427a26bd997daa7fbc657cd320bd3ea349253c87114dd68b73f8318080dd9",
      "0x01a8d53d1fa97e760f19ea8385a777d2660b3615412ce4c381cfd562a89b7889",
      "0x04f2429580a6148ef625520387e38373d6e7e09380f5ca9ce73288ab98e05b45",
      "0x17645d95165a7995e5ad1c0771d685fa8f2575e20c6fcfc7729628b44e0e2682",
      "0x1e6930d6c22422844f4a3988a2f8744e5179efdc4e13e5acb82cf4c5a16d2c41",
    ])
    expect((await claimFpcPolicyMerkleRoot(witness)).toString()).toBe(
      "0x19961c557fd0aa1ceab260ff0915d8f70aa11569c8a4c6c1d6ce8ef72ce2c5a4",
    )
  })

  it("derives the NameClaim nonce the Noir gate test pins", async () => {
    // The other half is `the_nonce_matches_the_typescript_builder` in claim_fpc/src/eligibility.nr.
    const nonce = await nameClaimNonce(AztecAddress.fromFieldUnsafe(new Fr(0x1234n)), new Fr(7n))
    expect(`0x${Buffer.from(nonce).toString("hex")}`).toBe(
      "0x0d15188575bcba3f3b8de88f2f875c3905443aedc92065d437224114cca377af",
    )
  })

  it("round-trips every rail with its own root and terms, keyed by declaration order", async () => {
    const manifest = await twoRailManifest()

    expect(manifest.version).toBe(3)
    expect(manifest.relayLedger).toBe(LEDGER.toString())
    expect(manifest.rails.map((rail) => rail.name)).toEqual(["registration", "registered"])
    // One root per rail, and they differ: a rail's policy binds only its own batches.
    expect(manifest.rails[0]!.policy.root).not.toBe(manifest.rails[1]!.policy.root)
    await expect(parseClaimFpcPolicyManifest(manifest)).resolves.toEqual(await expectedRails())
  })

  it("refuses to publish rails that name two ledgers", async () => {
    const ours = await policyOf([BY_ANY])
    const other = await buildClaimFpcPolicy([BY_ANY], FPC)
    expect(() =>
      serializeClaimFpcPolicyManifest([
        { name: "a", gate: "nameClaim", policy: ours, ...OPEN_TERMS },
        { name: "b", gate: "nameClaim", policy: other, ...OPEN_TERMS },
      ]),
    ).toThrow("one relay ledger")
  })

  it("refuses a rail whose entries do not reproduce its declared root", async () => {
    const manifest = await twoRailManifest()
    const tampered = {
      ...manifest,
      rails: [
        manifest.rails[0]!,
        {
          ...manifest.rails[1]!,
          policy: { ...manifest.rails[1]!.policy, root: new Fr(0xbadn).toString() },
        },
      ],
    }
    await expect(parseClaimFpcPolicyManifest(tampered)).rejects.toThrow("root mismatch")
  })

  it("rejects missing, incompatible, and malformed public manifests", async () => {
    const manifest = await twoRailManifest()
    const firstRail = (change: object) => ({
      ...manifest,
      rails: [{ ...manifest.rails[0]!, ...change }],
    })

    await expect(parseClaimFpcPolicyManifest(undefined)).rejects.toThrow("missing")
    // Version 2 priced batches by a tx count and named no ledger.
    await expect(parseClaimFpcPolicyManifest({ ...manifest, version: 2 })).rejects.toThrow(
      "version",
    )
    await expect(parseClaimFpcPolicyManifest({ ...manifest, depth: 5 })).rejects.toThrow("depth")
    await expect(parseClaimFpcPolicyManifest({ ...manifest, rails: [] })).rejects.toThrow(
      "no rails",
    )
    await expect(
      parseClaimFpcPolicyManifest({ ...manifest, relayLedger: "0x1234" }),
    ).rejects.toThrow("relay ledger")
    await expect(
      parseClaimFpcPolicyManifest({
        ...manifest,
        rails: [manifest.rails[0]!, { ...manifest.rails[1]!, name: manifest.rails[0]!.name }],
      }),
    ).rejects.toThrow("duplicate")
    await expect(
      parseClaimFpcPolicyManifest(firstRail({ gate: "someGateThisSdkCannotBuild" })),
    ).rejects.toThrow("witnesses for")
    await expect(
      parseClaimFpcPolicyManifest(
        firstRail({
          policy: {
            ...manifest.rails[0]!.policy,
            entries: [{ ...manifest.rails[0]!.policy.entries[0]!, maxGasLimit: "not-a-number" }],
          },
        }),
      ),
    ).rejects.toThrow("invalid")
    for (const [field, value] of [
      ["allowance", "1e21"],
      ["refillPeriod", 86400],
      ["maxAztecPerGas", "-1"],
      ["maxPriorityAztecPerGas", undefined],
      ["maxRelayTip", "0x10"],
      ["maxLatencyTip", "01"],
    ] as const) {
      await expect(parseClaimFpcPolicyManifest(firstRail({ [field]: value }))).rejects.toThrow(
        `invalid ${field}`,
      )
    }
  })

  it("resolves a declared rail name to its id and refuses an undeclared one", async () => {
    const rails = await parseClaimFpcPolicyManifest(await twoRailManifest())

    expect(railByName(rails, "registration").railId).toBe(0)
    expect(railByName(rails, "registered").railId).toBe(1)
    expect(railByName(rails, "registered").policy.root).toEqual((await policyOf([BY_ANY])).root)
    expect(() => railByName(rails, "no-such-rail")).toThrow("no rail named")
  })

  it("evicts rejected cached manifests so a corrected registry object can be retried", async () => {
    const validManifest = await twoRailManifest()
    const mutableManifest = {
      ...validManifest,
      rails: [
        {
          ...validManifest.rails[0]!,
          policy: { ...validManifest.rails[0]!.policy, root: new Fr(0xbadn).toString() },
        },
        validManifest.rails[1]!,
      ],
    }
    const contractService = {
      getContractRecord: async () => ({
        meta: { policyManifest: mutableManifest },
        address: FPC,
      }),
    } as unknown as ContractService

    await expect(loadClaimFpcPolicy(contractService, "registered")).rejects.toThrow("root mismatch")
    mutableManifest.rails[0]!.policy.root = validManifest.rails[0]!.policy.root
    await expect(loadClaimFpcPolicy(contractService, "registered")).resolves.toEqual({
      rail: (await expectedRails())[1],
      fpcAddress: FPC,
    })
  })

  it("changes the root when any policy field changes", async () => {
    const base = await policyOf(entries)

    for (const changed of [
      [{ ...BY_ADDRESS, kind: KIND_BY_CLASS }, RELAY, BY_SELF, BY_CLASS],
      [{ ...BY_ADDRESS, target: new Fr(0x999n) }, RELAY, BY_SELF, BY_CLASS],
      [{ ...BY_ADDRESS, selector: new Fr(0x999n) }, RELAY, BY_SELF, BY_CLASS],
      [BY_ADDRESS, { ...RELAY, max_gas_limit: 13n }, BY_SELF, BY_CLASS],
    ]) {
      expect((await policyOf(changed)).root).not.toEqual(base.root)
    }
  })

  it("selects address, class, and self leaves for a batch and rejects unknown calls", async () => {
    const policy = await policyOf(entries)
    const witnesses = claimFpcPolicyMerkleProofsForCalls(
      policy,
      [
        call(BY_ADDRESS.target, BY_ADDRESS.selector),
        call(new Fr(0x777n), BY_CLASS.selector),
        call(FPC.toField(), BY_SELF.selector),
      ],
      [undefined, { classId: BY_CLASS.target } as never, undefined],
      FPC,
    )

    expect(witnesses).toHaveLength(5)
    expect(witnesses.slice(0, 3).map((witness) => witness.entry)).toEqual([
      BY_ADDRESS,
      BY_CLASS,
      BY_SELF,
    ])
    expect(witnesses.slice(3)).toEqual([policy.emptyWitness, policy.emptyWitness])

    expect(() =>
      claimFpcPolicyMerkleProofsForCalls(
        policy,
        [call(new Fr(0x999n), BY_ADDRESS.selector)],
        [],
        FPC,
      ),
    ).toThrow("no entry")
    // A RELAY leaf names an L1 function: no L2 call matches it.
    expect(() =>
      claimFpcPolicyMerkleProofsForCalls(policy, [call(RELAY.target, RELAY.selector)], [], FPC),
    ).toThrow("no entry")

    expect(() =>
      claimFpcPolicyMerkleProofsForCalls(
        policy,
        Array.from({ length: 6 }, () => call(BY_ADDRESS.target, BY_ADDRESS.selector)),
        [],
        FPC,
      ),
    ).toThrow("at most 5")
  })

  it.each([
    ["a BY_SELF entry with a target", [{ ...BY_SELF, target: Fr.ONE }], "zero target"],
    [
      "more entries than leaves",
      Array.from({ length: CLAIM_FPC_POLICY_LEAVES + 1 }, (_, index) => ({
        ...BY_ADDRESS,
        target: new Fr(BigInt(index + 1)),
      })),
      "at most 64",
    ],
    ["no entries", [], "cannot be empty"],
    ["a duplicate entry", [BY_ADDRESS, BY_ADDRESS], "duplicate"],
    ["a BY_ANY entry with a target", [{ ...BY_ANY, target: Fr.ONE }], "zero target and selector"],
    ["an unknown kind", [{ ...BY_ADDRESS, kind: 6 }], "invalid ClaimFPC policy kind"],
    [
      "a RELAY target wider than an L1 address",
      [{ ...RELAY, target: new Fr(1n << 160n) }],
      "not an L1 address",
    ],
    [
      "a RELAY selector wider than four bytes",
      [{ ...RELAY, selector: new Fr(1n << 32n) }],
      "not an L1 selector",
    ],
    ["a RELAY entry with no gas cap", [{ ...RELAY, max_gas_limit: 0n }], "gas limit cap"],
    ["a RELAY gas cap wider than u64", [{ ...RELAY, max_gas_limit: 1n << 64n }], "gas limit cap"],
    [
      "a gas cap on an L2 entry",
      [{ ...BY_ADDRESS, max_gas_limit: 1n }],
      "only a RELAY policy entry",
    ],
  ])("rejects %s before deployment", async (_name, policyEntries, message) => {
    await expect(policyOf(policyEntries)).rejects.toThrow(message)
  })

  it("routes a call through the ByAny leaf unless it enters the FPC or the ledger", async () => {
    const toLedger = { ...BY_ADDRESS, target: LEDGER.toField(), selector: new Fr(0x301n) }
    const policy = await policyOf([BY_ADDRESS, BY_SELF, toLedger, BY_ANY])
    const leafOf = (c: FunctionCall) =>
      claimFpcPolicyMerkleProofsForCalls(policy, [c], [], FPC)[0]!.entry

    // A call a committed entry would match rides ByAny too: it is the one leaf an open rail needs.
    expect(leafOf(call(BY_ADDRESS.target, BY_ADDRESS.selector))).toEqual(BY_ANY)
    expect(leafOf(call(new Fr(0x999n), new Fr(0x888n)))).toEqual(BY_ANY)
    // ByAny reaches neither the FPC's own functions nor the ledger: each needs its own leaf.
    expect(leafOf(call(FPC.toField(), BY_SELF.selector))).toEqual(BY_SELF)
    expect(leafOf(call(LEDGER.toField(), toLedger.selector))).toEqual(toLedger)
    expect(() => leafOf(call(FPC.toField(), new Fr(0x888n)))).toThrow("no entry")
    expect(() => leafOf(call(LEDGER.toField(), new Fr(0x888n)))).toThrow("no entry")
    // A charge comes back from a private call only.
    expect(() => leafOf(call(FPC.toField(), BY_SELF.selector, FunctionType.PUBLIC))).toThrow(
      "no entry",
    )
  })

  it("matches a public call the same way as a private one", async () => {
    // Public legs are ordinary policy matches: the selector IS the function they run. The circuit
    // does not take this field's word for it: it re-derives the selector from the calldata the
    // batch dispatches (`bound_selector`, config.nr). An honest client's two agree.
    const publicCall = call(BY_ADDRESS.target, BY_ADDRESS.selector, FunctionType.PUBLIC)

    const perCall = await policyOf(entries)
    expect(claimFpcPolicyMerkleProofsForCalls(perCall, [publicCall], [], FPC)[0]!.entry).toEqual(
      BY_ADDRESS,
    )

    const open = await policyOf([BY_ANY])
    expect(claimFpcPolicyMerkleProofsForCalls(open, [publicCall], [], FPC)[0]!.entry).toEqual(
      BY_ANY,
    )

    // A public leg's calldata is bounded: the FPC holds the whole preimage to bind the selector.
    const oversized = FunctionCall.from({
      ...publicCall,
      args: Array.from({ length: 16 }, () => Fr.ZERO),
    })
    await expect(buildSponsoredCallBatch([oversized])).rejects.toThrow(/calldata fields/)
  })

  it("reports whether a policy sponsors any call", async () => {
    expect(claimFpcPolicySponsorsAnyCall(await policyOf(entries))).toBe(false)
    expect(claimFpcPolicySponsorsAnyCall(await policyOf([BY_ADDRESS, BY_ANY]))).toBe(true)
  })
})
