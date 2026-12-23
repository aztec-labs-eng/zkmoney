/** A relay request as a rail admits it: the policy entries a rail is built from, and the FPC call. */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import { describe, expect, it } from "vitest"
import { getAddress, type Hex } from "viem"
import type { RelayRequestParams } from "@aztec-relay/relay-lib"

import {
  KIND_BY_SELF,
  buildClaimFpcPolicy,
  claimFpcPolicyMerkleProofsForCalls,
  type ClaimFpcRailPolicy,
} from "../../../src/feePaymentMethod/claimFpc/claimSponsoredCall.js"
import {
  CLAIM_FPC_GIFT_FUNCTION,
  CLAIM_FPC_RELAY_FUNCTIONS,
  byAddressEntry,
  byAnyEntry,
  bySelfEntry,
  relayEntry,
  relayForwarderEntries,
} from "../../../src/feePaymentMethod/claimFpc/policyEntries.js"
import {
  ClaimFpcRelayRefusedError,
  buildClaimFpcRelayCall,
  claimFpcRelayLeaf,
} from "../../../src/feePaymentMethod/claimFpc/relayCall.js"

const FPC = AztecAddress.fromNumberUnsafe(0xf9c)
const LEDGER = AztecAddress.fromNumberUnsafe(0x1ed9e7)
const TARGET = "0x00000000000000000000000000000000deadbeef"
const SELECTOR = 0x12345678
const GAS_CAP = 120_000n

const fpcArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.claimFpc)
const policy = await buildClaimFpcPolicy(
  [
    byAnyEntry(),
    ...(await relayForwarderEntries(fpcArtifact)),
    relayEntry(TARGET, SELECTOR, GAS_CAP),
  ],
  LEDGER,
)
const rail: ClaimFpcRailPolicy = {
  railId: 1,
  name: "registered",
  gate: "registration",
  policy,
  allowance: 500n * 10n ** 18n,
  refillPeriod: 86_400n,
  maxAztecPerGas: 1_000n,
  maxPriorityAztecPerGas: 200n,
  maxRelayTip: 50_000n,
  maxLatencyTip: 300_000n,
}

/** A request at every cap of the rail and of its entry. */
const AT_CAPS: RelayRequestParams = {
  target: TARGET,
  selector: SELECTOR,
  args: `0x${"11".repeat(32)}`,
  gasLimit: GAS_CAP,
  maxAztecPerGas: rail.maxAztecPerGas,
  maxPriorityAztecPerGas: rail.maxPriorityAztecPerGas,
  relayTip: rail.maxRelayTip,
  deadline: 1_800_000_000n,
  latencyTip: rail.maxLatencyTip,
  latencyDeadline: 1_800_000_000n,
  salt: `0x${"00".repeat(31)}01`,
}

const build = (params: RelayRequestParams) =>
  buildClaimFpcRelayCall({ fpcAddress: FPC, fpcArtifact, rail, params })

describe("a rail's policy entries", () => {
  it("has one relay forwarder per size of the ledger's arguments", async () => {
    const entries = await relayForwarderEntries(fpcArtifact)
    expect(CLAIM_FPC_RELAY_FUNCTIONS).toEqual(
      [16, 32, 64, 128, 256, 512, 1024, 2048].map((size) => `relay_${size}_fields`),
    )
    expect(entries.every((entry) => entry.kind === KIND_BY_SELF)).toBe(true)
    expect(new Set(entries.map((entry) => entry.selector.toString())).size).toBe(8)
  })

  it("finds a relay entry by its L1 function, whatever the case of the address", () => {
    const leaf = claimFpcRelayLeaf(policy, getAddress(TARGET), SELECTOR)
    expect(leaf?.entry.max_gas_limit).toBe(GAS_CAP)
    expect(claimFpcRelayLeaf(policy, TARGET, SELECTOR)).toBe(leaf)
    expect(claimFpcRelayLeaf(policy, TARGET, SELECTOR + 1)).toBeUndefined()
    expect(
      claimFpcRelayLeaf(policy, "0x00000000000000000000000000000000deadbeee", SELECTOR),
    ).toBeUndefined()
  })

  it("refuses an entry for a function the artifact lacks", async () => {
    await expect(bySelfEntry(fpcArtifact, "relay_8_fields")).rejects.toThrow(
      /no "relay_8_fields" function/,
    )
    await expect(byAddressEntry(LEDGER, fpcArtifact, "credit")).rejects.toThrow(
      /no "credit" function/,
    )
  })

  it("names the gift function the FPC has", async () => {
    const entry = await bySelfEntry(fpcArtifact, CLAIM_FPC_GIFT_FUNCTION)
    expect(entry.selector.equals(Fr.ZERO)).toBe(false)
  })
})

describe("buildClaimFpcRelayCall", () => {
  it("builds the FPC's forwarder call for a request at every cap, charged at its max cost", async () => {
    const built = await build(AT_CAPS)

    expect(built.call.name).toBe("relay_16_fields")
    expect(built.call.to.equals(FPC)).toBe(true)
    expect(built.request.app).toBe(FPC.toString())
    expect(built.charge).toBe(built.maxCost)
    expect(built.charge).toBeGreaterThan(
      GAS_CAP * rail.maxAztecPerGas + rail.maxRelayTip + rail.maxLatencyTip,
    )
    // The batch matches the call to the forwarder's own leaf.
    const [leaf] = claimFpcPolicyMerkleProofsForCalls(policy, [built.call], [], FPC)
    expect(leaf!.entry).toMatchObject({
      kind: KIND_BY_SELF,
      selector: built.call.selector.toField(),
    })
  })

  it.each([
    [496, "relay_16_fields"],
    [497, "relay_32_fields"],
    [2048 * 31, "relay_2048_fields"],
  ])("takes the smallest forwarder that holds %d bytes of arguments", async (bytes, name) => {
    const args = `0x${"ab".repeat(bytes)}` as Hex
    expect((await build({ ...AT_CAPS, args })).call.name).toBe(name)
  })

  it.each([
    ["notWhitelisted", { selector: SELECTOR + 1 }],
    ["notWhitelisted", { target: "0x00000000000000000000000000000000deadbeee" }],
    ["gasLimit", { gasLimit: GAS_CAP + 1n }],
    ["gasPrice", { maxAztecPerGas: rail.maxAztecPerGas + 1n }],
    ["priorityGasPrice", { maxPriorityAztecPerGas: rail.maxPriorityAztecPerGas + 1n }],
    ["relayTip", { relayTip: rail.maxRelayTip + 1n }],
    ["latencyTip", { latencyTip: rail.maxLatencyTip + 1n }],
    ["latencyDeadline", { latencyDeadline: AT_CAPS.deadline + 1n }],
  ] as const)("refuses a request the rail would, as %s", async (reason, over) => {
    const refusal = await build({ ...AT_CAPS, ...over }).catch((err: unknown) => err)
    expect(refusal).toBeInstanceOf(ClaimFpcRelayRefusedError)
    expect(refusal).toMatchObject({ reason })
  })

  it("lets a request without a latency tip name any latency deadline", async () => {
    const built = await build({
      ...AT_CAPS,
      latencyTip: 0n,
      latencyDeadline: AT_CAPS.deadline + 1n,
    })
    expect(built.request.latencyTip).toBe(0n)
  })
})
