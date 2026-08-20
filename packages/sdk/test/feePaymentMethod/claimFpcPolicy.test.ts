import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { FunctionCall, FunctionSelector, FunctionType } from "@aztec/stdlib/abi"
import { describe, expect, it } from "vitest"
import type { ContractService } from "@obsidion/contracts"

import {
  CLAIM_FPC_POLICY_DEPTH,
  CLAIM_FPC_POLICY_LEAVES,
  KIND_BY_ADDRESS,
  KIND_BY_CLASS,
  KIND_BY_SELF,
  KIND_OPEN_BATCH,
  buildClaimFpcPolicy,
  claimFpcPolicyMerkleProofsForCalls,
  claimFpcPolicyMerkleRoot,
  parseClaimFpcPolicyManifest,
  serializeClaimFpcPolicy,
} from "../../src/feePaymentMethod/claimSponsoredCall.js"
import { loadClaimFpcPolicy } from "../../src/services/claimSponsor.js"

const entries = [
  { kind: KIND_BY_ADDRESS, target: new Fr(0x101n), selector: new Fr(0x201n), max_fee: 11n },
  { kind: KIND_BY_CLASS, target: new Fr(0x102n), selector: new Fr(0x202n), max_fee: 12n },
  { kind: KIND_BY_SELF, target: Fr.ZERO, selector: new Fr(0x203n), max_fee: 13n },
]

function call(to: Fr, selector: Fr): FunctionCall {
  return FunctionCall.from({
    name: "test",
    to: AztecAddress.fromFieldUnsafe(to),
    selector: FunctionSelector.fromField(selector),
    type: FunctionType.PRIVATE,
    isStatic: false,
    hideMsgSender: false,
    args: [],
    returnTypes: [],
  })
}

describe("ClaimFPC Merkle policy", () => {
  it("commits every entry into a fixed 64-leaf tree", async () => {
    const policy = await buildClaimFpcPolicy(entries)

    expect(CLAIM_FPC_POLICY_DEPTH).toBe(6)
    expect(CLAIM_FPC_POLICY_LEAVES).toBe(64)
    expect(policy.witnesses.map(({ entry }) => entry)).toEqual(entries)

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
    const witness = (await buildClaimFpcPolicy(entries)).witnesses[1]!

    expect(witness.leaf_index).toBe(1)
    expect(witness.sibling_path.map((sibling) => sibling.toString())).toEqual([
      "0x257857454af9dde5f54aa0307948d0d1d6f41c92cee16c7a8599979d5b0abe8c",
      "0x2de03ff10a62c8347db7e10667b34a35aebd608f98ebf46ba191bb15c4b0aaea",
      "0x01a8d53d1fa97e760f19ea8385a777d2660b3615412ce4c381cfd562a89b7889",
      "0x04f2429580a6148ef625520387e38373d6e7e09380f5ca9ce73288ab98e05b45",
      "0x17645d95165a7995e5ad1c0771d685fa8f2575e20c6fcfc7729628b44e0e2682",
      "0x1e6930d6c22422844f4a3988a2f8744e5179efdc4e13e5acb82cf4c5a16d2c41",
    ])
    expect((await claimFpcPolicyMerkleRoot(witness)).toString()).toBe(
      "0x137155a814cbe1b4698468c4f8df80a01e5788e2f7ffa6f0fec1d7b8978f1fdd",
    )
  })

  it("round-trips a public manifest only when its declared root is correct", async () => {
    const policy = await buildClaimFpcPolicy(entries)
    const manifest = serializeClaimFpcPolicy(policy)

    await expect(parseClaimFpcPolicyManifest(manifest)).resolves.toEqual(policy)
    await expect(
      parseClaimFpcPolicyManifest({ ...manifest, root: new Fr(0xbadn).toString() }),
    ).rejects.toThrow("root")
  })

  it("rejects missing, incompatible, and malformed public manifests", async () => {
    const manifest = serializeClaimFpcPolicy(await buildClaimFpcPolicy(entries))

    await expect(parseClaimFpcPolicyManifest(undefined)).rejects.toThrow("missing")
    await expect(parseClaimFpcPolicyManifest({ ...manifest, version: 2 })).rejects.toThrow(
      "version",
    )
    await expect(parseClaimFpcPolicyManifest({ ...manifest, depth: 5 })).rejects.toThrow("depth")
    await expect(
      parseClaimFpcPolicyManifest({
        ...manifest,
        entries: [{ ...manifest.entries[0]!, maxFee: "not-a-number" }],
      }),
    ).rejects.toThrow("invalid")
  })

  it("evicts rejected cached manifests so a corrected registry object can be retried", async () => {
    const fpcAddress = AztecAddress.fromFieldUnsafe(new Fr(0xf0cn))
    const validManifest = serializeClaimFpcPolicy(await buildClaimFpcPolicy(entries))
    const mutableManifest = { ...validManifest, root: new Fr(0xbadn).toString() }
    const contractService = {
      getRegistryContractMetadata: async () => ({ policyManifest: mutableManifest }),
      getContractAddress: async () => fpcAddress,
    } as unknown as ContractService

    await expect(loadClaimFpcPolicy(contractService)).rejects.toThrow("root")
    mutableManifest.root = validManifest.root
    await expect(loadClaimFpcPolicy(contractService)).resolves.toEqual({
      policy: await buildClaimFpcPolicy(entries),
      fpcAddress,
    })
  })

  it("pairs the FPC address with the policy from the same registry read", async () => {
    const redeployedAddress = AztecAddress.fromFieldUnsafe(new Fr(0xf0c2n))
    const manifest = serializeClaimFpcPolicy(await buildClaimFpcPolicy(entries))
    let address = AztecAddress.fromFieldUnsafe(new Fr(0xf0c1n))
    const contractService = {
      // The metadata read is what refetches the registry, so it publishes the redeployed record.
      getRegistryContractMetadata: async () => {
        address = redeployedAddress
        return { policyManifest: manifest }
      },
      getContractAddress: async () => address,
    } as unknown as ContractService

    await expect(loadClaimFpcPolicy(contractService)).resolves.toEqual({
      policy: await buildClaimFpcPolicy(entries),
      fpcAddress: redeployedAddress,
    })
  })

  it("changes the root when any policy field changes", async () => {
    const base = await buildClaimFpcPolicy(entries)

    for (const changed of [
      { ...entries[0]!, kind: KIND_BY_CLASS },
      { ...entries[0]!, target: new Fr(0x999n) },
      { ...entries[0]!, selector: new Fr(0x999n) },
      { ...entries[0]!, max_fee: 999n },
    ]) {
      const policy = await buildClaimFpcPolicy([changed, ...entries.slice(1)])
      expect(policy.root).not.toEqual(base.root)
    }
  })

  it("selects address, class, and self leaves for a batch and rejects unknown calls", async () => {
    const policy = await buildClaimFpcPolicy(entries)
    const fpcAddress = AztecAddress.fromFieldUnsafe(new Fr(0xf0cn))
    const witnesses = claimFpcPolicyMerkleProofsForCalls(
      policy,
      [
        call(entries[0]!.target, entries[0]!.selector),
        call(new Fr(0x777n), entries[1]!.selector),
        call(fpcAddress.toField(), entries[2]!.selector),
      ],
      [undefined, { classId: entries[1]!.target } as never, undefined],
      fpcAddress,
    )

    expect(witnesses).toHaveLength(4)
    expect(witnesses.slice(0, 3).map((witness) => witness.leaf_index)).toEqual([0, 1, 2])
    expect(witnesses[3]).toEqual(policy.emptyWitness)

    expect(() =>
      claimFpcPolicyMerkleProofsForCalls(
        policy,
        [call(new Fr(0x999n), entries[0]!.selector)],
        [],
        fpcAddress,
      ),
    ).toThrow("no entry")

    expect(() =>
      claimFpcPolicyMerkleProofsForCalls(
        policy,
        Array.from({ length: 5 }, () => call(entries[0]!.target, entries[0]!.selector)),
        [],
        fpcAddress,
      ),
    ).toThrow("at most 4")
  })

  it("rejects malformed or oversized immutable policies before deployment", async () => {
    await expect(
      buildClaimFpcPolicy([{ kind: KIND_BY_SELF, target: Fr.ONE, selector: Fr.ONE, max_fee: 1n }]),
    ).rejects.toThrow("zero target")

    await expect(
      buildClaimFpcPolicy(
        Array.from({ length: CLAIM_FPC_POLICY_LEAVES + 1 }, (_, index) => ({
          kind: KIND_BY_ADDRESS,
          target: new Fr(BigInt(index + 1)),
          selector: Fr.ONE,
          max_fee: 1n,
        })),
      ),
    ).rejects.toThrow("at most 64")

    await expect(buildClaimFpcPolicy([entries[0]!, entries[0]!])).rejects.toThrow("duplicate")

    await expect(
      buildClaimFpcPolicy([
        { kind: KIND_OPEN_BATCH, target: Fr.ONE, selector: Fr.ZERO, max_fee: 1n },
      ]),
    ).rejects.toThrow("zero target and selector")
  })

  it("falls back to an OPEN_BATCH leaf for any non-FPC call, never for the FPC itself", async () => {
    const open = { kind: KIND_OPEN_BATCH, target: Fr.ZERO, selector: Fr.ZERO, max_fee: 99n }
    const policy = await buildClaimFpcPolicy([entries[0]!, open])
    const fpcAddress = AztecAddress.fromFieldUnsafe(new Fr(0xf0cn))

    const witnesses = claimFpcPolicyMerkleProofsForCalls(
      policy,
      [
        // A specific entry outranks OPEN (its max_fee is per call, not per batch)...
        call(entries[0]!.target, entries[0]!.selector),
        // ...and anything else rides the OPEN leaf, no class witness needed.
        call(new Fr(0x999n), new Fr(0x888n)),
      ],
      [],
      fpcAddress,
    )
    expect(witnesses[0]!.entry.kind).toBe(KIND_BY_ADDRESS)
    expect(witnesses[1]!.entry.kind).toBe(KIND_OPEN_BATCH)

    expect(() =>
      claimFpcPolicyMerkleProofsForCalls(
        policy,
        [call(fpcAddress.toField(), new Fr(0x888n))],
        [],
        fpcAddress,
      ),
    ).toThrow("no entry")
  })
})
