/**
 * A ClaimFPC's config as its deployment publishes it: what the sdk reads, what it refuses, and the hash that the FPC's
 * address commits to.
 */
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import { numberToHex, type Hex } from "viem"
import { describe, expect, it } from "vitest"

import {
  UnknownRailError,
  claimFpcConfigHash,
  parseClaimFpcConfig,
  railByName,
  type ClaimFpcConfigJson,
} from "../../../src/feePaymentMethod/claimFpc/claimFpcConfig.js"

const artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.claimFpc)

const address = (value: number) => numberToHex(value, { size: 20 })
const word = (value: number) => numberToHex(value, { size: 32 })
const half = (value: number) => numberToHex(value, { size: 16 }).slice(2)

/** `two_rail_config` of claim_fpc/src/config.nr, whose set fields all differ. */
const SWEEP_RAIL = {
  name: "registration",
  gate: "nameClaim",
  gateSelector: "0x000000a1",
  relay: { target: address(0xb1), selector: "0x000000c1" },
  allowance: "13",
  refillPeriod: "14",
  maxAztecPerGas: "15",
  maxPriorityAztecPerGas: "16",
  maxRelayTip: "17",
  maxLatencyTip: "18",
} as const
const OPEN_RAIL = {
  name: "registered",
  gate: "registration",
  gateSelector: "0x000000a2",
  allowance: "0",
  refillPeriod: "0",
  maxAztecPerGas: "0",
  maxPriorityAztecPerGas: "0",
  maxRelayTip: "0",
  maxLatencyTip: "0",
} as const
const CONFIG: ClaimFpcConfigJson = {
  domainOwnerPubKey: `0x04${half(1)}${half(2)}${half(3)}${half(4)}`,
  registryDomainSeparator: `0x${half(5)}${half(6)}`,
  accountFactory: address(7),
  accountImplementation: address(8),
  namePortal: address(9),
  namePortalRecipient: word(10),
  migrationClaimDeadline: "11",
  relayLedger: word(12),
  claimSecret: word(19),
  rails: [SWEEP_RAIL, OPEN_RAIL],
}

const hashOf = async (json: unknown) =>
  (await claimFpcConfigHash(artifact, parseClaimFpcConfig(json).config)).toString()

describe("claimFpcConfigHash", () => {
  it("is the hash that the contract computes", async () => {
    // The other half is `the_hash_matches_the_typescript_builder` in claim_fpc/src/config.nr.
    expect(await hashOf(CONFIG)).toBe(
      "0x10ebaf13761195b31f30a2c7c73b40f4fb3d02d14550c180b38e6116c16e8e15",
    )
  })

  it.each<[string, Partial<ClaimFpcConfigJson>]>([
    ["domainOwnerPubKey", { domainOwnerPubKey: `0x04${half(1)}${half(2)}${half(3)}${half(5)}` }],
    ["registryDomainSeparator", { registryDomainSeparator: `0x${half(5)}${half(7)}` }],
    ["accountFactory", { accountFactory: address(20) }],
    ["accountImplementation", { accountImplementation: address(20) }],
    ["namePortal", { namePortal: address(20) }],
    ["namePortalRecipient", { namePortalRecipient: word(20) }],
    ["migrationClaimDeadline", { migrationClaimDeadline: "20" }],
    ["relayLedger", { relayLedger: word(20) }],
    ["claimSecret", { claimSecret: word(20) }],
    ["a rail's gate", { rails: [{ ...SWEEP_RAIL, gateSelector: "0x000000a3" }, OPEN_RAIL] }],
    [
      "a rail's relay target",
      {
        rails: [{ ...SWEEP_RAIL, relay: { ...SWEEP_RAIL.relay, target: address(20) } }, OPEN_RAIL],
      },
    ],
    [
      "a rail's relay selector",
      {
        rails: [
          { ...SWEEP_RAIL, relay: { ...SWEEP_RAIL.relay, selector: "0x00000014" } },
          OPEN_RAIL,
        ],
      },
    ],
    ["a rail's allowance", { rails: [{ ...SWEEP_RAIL, allowance: "20" }, OPEN_RAIL] }],
    ["a rail's refill period", { rails: [{ ...SWEEP_RAIL, refillPeriod: "20" }, OPEN_RAIL] }],
    ["a rail's gas price cap", { rails: [{ ...SWEEP_RAIL, maxAztecPerGas: "20" }, OPEN_RAIL] }],
    [
      "a rail's priority fee cap",
      { rails: [{ ...SWEEP_RAIL, maxPriorityAztecPerGas: "20" }, OPEN_RAIL] },
    ],
    ["a rail's relay tip cap", { rails: [{ ...SWEEP_RAIL, maxRelayTip: "20" }, OPEN_RAIL] }],
    ["a rail's latency tip cap", { rails: [{ ...SWEEP_RAIL, maxLatencyTip: "20" }, OPEN_RAIL] }],
    ["the rails' order", { rails: [OPEN_RAIL, SWEEP_RAIL] }],
    ["the number of rails", { rails: [SWEEP_RAIL] }],
  ])("commits to %s", async (_, change) => {
    expect(await hashOf({ ...CONFIG, ...change })).not.toBe(await hashOf(CONFIG))
  })
})

describe("parseClaimFpcConfig", () => {
  it("numbers the rails in the order they are published", () => {
    const { rails } = parseClaimFpcConfig(CONFIG)
    expect(rails).toEqual([
      {
        railId: 0,
        name: "registration",
        gate: "nameClaim",
        relay: { target: address(0xb1), selector: "0x000000c1" },
        allowance: 13n,
        refillPeriod: 14n,
        maxAztecPerGas: 15n,
        maxPriorityAztecPerGas: 16n,
        maxRelayTip: 17n,
        maxLatencyTip: 18n,
      },
      {
        railId: 1,
        name: "registered",
        gate: "registration",
        allowance: 0n,
        refillPeriod: 0n,
        maxAztecPerGas: 0n,
        maxPriorityAztecPerGas: 0n,
        maxRelayTip: 0n,
        maxLatencyTip: 0n,
      },
    ])
  })

  const FIELD_MODULUS: Hex = "0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001"
  const rail = (change: object) => ({ ...CONFIG, rails: [{ ...SWEEP_RAIL, ...change }] })
  it.each([
    ["no config", undefined, "config:"],
    ["no rail", { ...CONFIG, rails: [] }, "rails:"],
    [
      "more rails than the contract has slots",
      { ...CONFIG, rails: ["a", "b", "c", "d", "e"].map((name) => ({ ...OPEN_RAIL, name })) },
      "rails:",
    ],
    [
      "two rails of one name",
      { ...CONFIG, rails: [OPEN_RAIL, OPEN_RAIL] },
      "rails: rail names must be unique",
    ],
    ["a gate the sdk has no witness for", rail({ gate: "password" }), "rails.0.gate:"],
    [
      "a rail that marks its slot empty",
      rail({ gateSelector: "0x00000000" }),
      "rails.0.gateSelector: must not be zero",
    ],
    [
      "a relay target that would relay any call",
      rail({ relay: { target: address(0), selector: "0x000000c1" } }),
      "rails.0.relay.target: must not be zero",
    ],
    ["an allowance past u128", rail({ allowance: `${1n << 128n}` }), "must fit u128"],
    ["a refill period past u64", rail({ refillPeriod: `${1n << 64n}` }), "must fit u64"],
    ["a number", rail({ allowance: 13 }), "rails.0.allowance:"],
    ["a signed amount", rail({ maxRelayTip: "-1" }), "maxRelayTip: must be a decimal string"],
    ["a hex amount", rail({ maxLatencyTip: "0x10" }), "maxLatencyTip: must be a decimal string"],
    ["no relay ledger", { ...CONFIG, relayLedger: undefined }, "relayLedger:"],
    ["the zero relay ledger", { ...CONFIG, relayLedger: word(0) }, "relayLedger: must not be zero"],
    [
      "an L2 address past the field",
      { ...CONFIG, namePortalRecipient: FIELD_MODULUS },
      "namePortalRecipient: must be a field element",
    ],
    [
      "a compressed public key",
      { ...CONFIG, domainOwnerPubKey: `0x02${half(1)}${half(2)}` },
      "domainOwnerPubKey: must be 65 bytes",
    ],
  ])("refuses %s, and names the field", (_, json, message) => {
    expect(() => parseClaimFpcConfig(json)).toThrow(`invalid ClaimFPC config: `)
    expect(() => parseClaimFpcConfig(json)).toThrow(message)
  })
})

describe("railByName", () => {
  const { rails } = parseClaimFpcConfig(CONFIG)

  it("finds the rail that a flow names", () => {
    expect(railByName(rails, "registered").railId).toBe(1)
  })

  it("refuses a name the deployment does not offer", () => {
    expect(() => railByName(rails, "voucher")).toThrow(UnknownRailError)
  })
})
