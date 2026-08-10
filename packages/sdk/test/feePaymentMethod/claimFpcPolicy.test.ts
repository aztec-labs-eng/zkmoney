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
    const validManifest = serializeClaimFpcPolicy(await buildClaimFpcPolicy(entries))
    const mutableManifest = { ...validManifest, root: new Fr(0xbadn).toString() }
    const contractService = {
      getRegistryContractMetadata: async () => ({ policyManifest: mutableManifest }),
    } as unknown as ContractService

    await expect(loadClaimFpcPolicy(contractService)).rejects.toThrow("root")
    mutableManifest.root = validManifest.root
    await expect(loadClaimFpcPolicy(contractService)).resolves.toEqual(
      await buildClaimFpcPolicy(entries),
    )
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
  })
})
