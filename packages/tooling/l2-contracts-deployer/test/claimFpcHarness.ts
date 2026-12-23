/** What the ClaimFPC config tests build on: manifest fields, the two artifacts and a fake L1. */
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { Hex, PublicClient } from "viem"
import { Network } from "@obsidion/core/constants"
import type { OxideFeature } from "@obsidion/core/types"
import {
  DEFAULT_CONTRACTS,
  getHardcodedArtifact,
  getRelayLedgerArtifact,
  type ClaimFpcWhitelistEntry,
} from "@obsidion/sdk"

import { buildClaimFpcConfig, type ClaimFpcConfigInputs } from "../src/claimFpcConfig.js"
import {
  resolveClaimFpcPolicySurface,
  type ClaimFpcPolicySurface,
  type ClaimFpcPolicyTuple,
  type ClaimFpcRailSpec,
} from "../src/claimFpcPolicy.js"
import { CLAIM_FPC_RAILS } from "../src/claimFpcRails.js"

export const REGISTRY = "0x00000000000000000000000000000000000eeee1" as Hex
export const FACTORY = "0x00000000000000000000000000000000000eeee2" as Hex
export const IMPLEMENTATION = "0x00000000000000000000000000000000000eeee3" as Hex
export const NAME_PORTAL = "0x00000000000000000000000000000000000eeee4" as Hex
/** An uncompressed secp256k1 public key; the config only splits it into field halves. */
export const DOMAIN_OWNER_PUB_KEY =
  ("0x04ba5734d8f7091719471e7f7ed6b9df170dc70cc661ca05e688601ad984f068b0" +
    "d67351e5f06073092499336ab0839ef8a521afd334e53807205fa2f08eec74f4") as Hex

/** The frozen portals of the tuple's two migration features. */
export const SOURCE_PORTALS = [
  "0x00000000000000000000000000000000000b0001",
  "0x00000000000000000000000000000000000b0002",
] as const

/** A manifest feature that migrates funds out of the frozen portal `sourcePortal`. */
export function migrationFeature(
  id: string,
  sourcePortal?: string | number | boolean,
): OxideFeature {
  const variables: OxideFeature["variables"] = sourcePortal === undefined ? {} : { sourcePortal }
  return { id, project: "migration", bridges: {}, contracts: {}, variables }
}

/** Manifest fields that name every contract a rail relays to, each at its own address. */
export const TUPLE = {
  registrationSIPAFactory: "0x00000000000000000000000000000000000a0001",
  depositSIPAFactory: "0x00000000000000000000000000000000000a0002",
  addPasskeySIPAFactory: "0x00000000000000000000000000000000000a0003",
  entryPoint: "0x00000000000000000000000000000000000a0004",
  oxideWithdrawer: "0x00000000000000000000000000000000000a0005",
  fpcFunderFeePool: "0x00000000000000000000000000000000000a0006",
  relayFunder: "0x00000000000000000000000000000000000a0007",
  relayLedger: "0x00000000000000000000000000000000000000000000000000000000001ed9e7",
  features: [
    migrationFeature("fea-migdai", SOURCE_PORTALS[0]),
    { id: "fea-multistep", project: "multistep", bridges: {}, contracts: {}, variables: {} },
    migrationFeature("fea-migsusds", SOURCE_PORTALS[1]),
  ],
} satisfies ClaimFpcPolicyTuple

export const NAME_PORTAL_RECIPIENT = AztecAddress.fromStringUnsafe(
  "0x15cd6b14759b315baf74cd8f5934fa951ad9a2336e2968038835e84e1261612b",
)
export const MIGRATION_CLAIM_DEADLINE = 1_794_082_763n

/** What the rails' leaves name on `tuple`, with the compiled ClaimFPC and RelayLedger. */
export async function surface(
  tuple: ClaimFpcPolicyTuple = TUPLE,
  network: Network = Network.TESTNET,
): Promise<ClaimFpcPolicySurface> {
  return resolveClaimFpcPolicySurface(tuple, network, {
    claimFpc: await getHardcodedArtifact(DEFAULT_CONTRACTS.claimFpc),
    relayLedger: await getRelayLedgerArtifact(),
  })
}

/** The config a deploy builds on `TUPLE`, with `overrides` over its inputs. */
export async function buildConfig(overrides: Partial<ClaimFpcConfigInputs> = {}) {
  return buildClaimFpcConfig({
    surface: await surface(),
    l1: { readContract: async () => IMPLEMENTATION } as unknown as PublicClient,
    registry: REGISTRY,
    namePortal: NAME_PORTAL,
    factory: FACTORY,
    chainId: 31337,
    domainOwnerPubKey: DOMAIN_OWNER_PUB_KEY,
    namePortalRecipient: NAME_PORTAL_RECIPIENT,
    migrationClaimDeadline: MIGRATION_CLAIM_DEADLINE,
    ...overrides,
  })
}

/** The shipped rail `name`. */
export function shippedRail(name: string): ClaimFpcRailSpec {
  const spec = CLAIM_FPC_RAILS.find((rail) => rail.name === name)
  if (!spec) throw new Error(`no shipped rail named ${name}`)
  return spec
}

/** The shipped rails with the rail `name` changed by `change`. */
export function shippedRailsWith(
  name: string,
  change: (spec: ClaimFpcRailSpec) => ClaimFpcRailSpec,
): ClaimFpcRailSpec[] {
  const changed = change(shippedRail(name))
  return CLAIM_FPC_RAILS.map((spec) => (spec.name === name ? changed : spec))
}

/** `spec` with its own leaves changed by `change`. */
export function withLeaves(
  spec: ClaimFpcRailSpec,
  change: (leaves: ClaimFpcWhitelistEntry[]) => ClaimFpcWhitelistEntry[],
): ClaimFpcRailSpec {
  return { ...spec, leaves: async (on) => change(await spec.leaves(on)) }
}
