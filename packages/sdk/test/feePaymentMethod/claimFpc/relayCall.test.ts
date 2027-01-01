/** A relay request as a ClaimFPC batch carries it: the call of the FPC, and what a rail refuses. */
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import { describe, expect, it } from "vitest"
import { getAddress, type Hex } from "viem"
import type { RelayRequestParams } from "@aztec-relay/relay-lib"

import type { ClaimFpcRail } from "../../../src/feePaymentMethod/claimFpc/claimFpcConfig.js"
import {
  ClaimFpcRelayRefusedError,
  buildClaimFpcRelayCall,
  claimFpcRelays,
} from "../../../src/feePaymentMethod/claimFpc/relayCall.js"

const FPC = AztecAddress.fromNumberUnsafe(0xf9c)
const TARGET = "0x00000000000000000000000000000000deadbeef"
const SELECTOR = 0x12345678

const fpcArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.claimFpc)
/** A rail that relays any L1 call. */
const rail: ClaimFpcRail = {
  railId: 1,
  name: "registered",
  gate: "registration",
  allowance: 500n * 10n ** 18n,
  refillPeriod: 86_400n,
  maxAztecPerGas: 1_000n,
  maxPriorityAztecPerGas: 200n,
  maxRelayTip: 50_000n,
  maxLatencyTip: 300_000n,
  maxRelayLifetime: 86_400n,
  minRelayBalance: 0n,
  maxL2Fee: 1_000_000n,
}
/** A rail that relays one L1 function. */
const sweepRail: ClaimFpcRail = { ...rail, relay: { target: TARGET, selector: "0x12345678" } }

/** A request at every cap of the rail. */
const AT_CAPS: RelayRequestParams = {
  target: TARGET,
  selector: SELECTOR,
  args: `0x${"11".repeat(32)}`,
  gasLimit: 120_000n,
  maxAztecPerGas: rail.maxAztecPerGas,
  maxPriorityAztecPerGas: rail.maxPriorityAztecPerGas,
  relayTip: rail.maxRelayTip,
  deadline: 1_800_000_000n,
  latencyTip: rail.maxLatencyTip,
  latencyDeadline: 1_800_000_000n,
  salt: `0x${"00".repeat(31)}01`,
}

const build = (params: RelayRequestParams, on = rail) =>
  buildClaimFpcRelayCall({ fpcAddress: FPC, fpcArtifact, rail: on, params })

const refusalOf = (params: RelayRequestParams, on?: ClaimFpcRail) =>
  build(params, on).then(
    () => undefined,
    (error: unknown) => error,
  )

const OTHER_CALLS = [
  ["another function of its target", { target: TARGET, selector: SELECTOR + 1 }],
  [
    "its selector at another target",
    { target: "0x00000000000000000000000000000000deadbeee", selector: SELECTOR },
  ],
] as const

describe("claimFpcRelays", () => {
  it("finds the call a rail names, whatever the case of the address", () => {
    expect(claimFpcRelays(sweepRail, { target: TARGET, selector: SELECTOR })).toBe(true)
    expect(claimFpcRelays(sweepRail, { target: getAddress(TARGET), selector: SELECTOR })).toBe(true)
  })

  it.each(OTHER_CALLS)("tells %s from it", (_, call) => {
    expect(claimFpcRelays(sweepRail, call)).toBe(false)
    expect(claimFpcRelays(rail, call)).toBe(true)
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
      AT_CAPS.gasLimit * rail.maxAztecPerGas + rail.maxRelayTip + rail.maxLatencyTip,
    )
  })

  it.each([
    [16 * 31, "relay_16_fields"],
    [16 * 31 + 1, "relay_32_fields"],
    [64 * 31, "relay_64_fields"],
    [128 * 31, "relay_128_fields"],
    [256 * 31, "relay_256_fields"],
    [512 * 31, "relay_512_fields"],
    [1024 * 31, "relay_1024_fields"],
    [2048 * 31, "relay_2048_fields"],
  ])("takes the smallest forwarder that holds %d bytes of arguments", async (bytes, name) => {
    const args = `0x${"ab".repeat(bytes)}` as Hex
    expect((await build({ ...AT_CAPS, args })).call.name).toBe(name)
  })

  it.each(OTHER_CALLS)("refuses %s on a rail that names one call", async (_, call) => {
    const refusal = await refusalOf({ ...AT_CAPS, ...call }, sweepRail)
    expect(refusal).toBeInstanceOf(ClaimFpcRelayRefusedError)
    expect(refusal).toMatchObject({ reason: "otherCall" })
  })

  it.each([
    ["gasPrice", { maxAztecPerGas: rail.maxAztecPerGas + 1n }],
    ["priorityGasPrice", { maxPriorityAztecPerGas: rail.maxPriorityAztecPerGas + 1n }],
    ["relayTip", { relayTip: rail.maxRelayTip + 1n }],
    ["latencyTip", { latencyTip: rail.maxLatencyTip + 1n }],
    ["latencyDeadline", { latencyDeadline: AT_CAPS.deadline + 1n }],
  ] as const)("refuses a request the rail would, as %s", async (reason, over) => {
    const refusal = await refusalOf({ ...AT_CAPS, ...over })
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
