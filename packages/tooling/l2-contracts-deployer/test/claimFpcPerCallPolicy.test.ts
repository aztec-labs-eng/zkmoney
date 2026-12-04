/**
 * The rails' policy entries, built from the real artifacts and the real gas derivation.
 *
 * The per-call shape is off the shipped path (`CLAIM_FPC_POLICY_MODE` is `"open"`), so nothing else
 * would notice it rotting — a renamed contract function, a gas-model drift, or a duplicate leaf
 * would surface only when someone flips the constant, at deploy time, against a real chain. The
 * strict registration rail IS shipped, and what makes it strict is exactly its one leaf and its
 * one-shot allowance, so those are pinned here too.
 */
import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { FunctionSelector, loadContractArtifact } from "@aztec-labs/stdlib/abi"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { getContractClassFromArtifact } from "@aztec-labs/stdlib/contract"
import type { NoirCompiledContract } from "@aztec-labs/stdlib/noir"
import type { Hex, PublicClient } from "viem"
import {
  CLAIM_FPC_MAX_BATCH_DA_GAS,
  CLAIM_FPC_MAX_BATCH_L2_GAS,
  CLAIM_FPC_MAX_FEE_PER_GAS,
} from "@obsidion/core/constants"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import {
  CLAIM_FPC_GATE_NONE,
  KIND_BY_ADDRESS,
  KIND_BY_ANY,
  KIND_BY_CLASS,
  KIND_BY_SELF,
  buildClaimFpcPolicy,
  gateSelector,
  getBroadcasterArtifact,
} from "@obsidion/sdk"
import {
  CLAIM_FPC_RAILS,
  CLAIM_FPC_RAIL_REGISTRATION_BROADCAST,
  CLAIM_FPC_RAIL_REGISTERED,
  CLAIM_FPC_RAIL_VOUCHER,
  type RailSpec,
  buildClaimFpcConfig,
  buildClaimFpcPerCallEntries,
  buildClaimFpcRailEntries,
  claimFpcMaxFeePerGas,
} from "../src/claimFpcConfig.js"

const FEE = CLAIM_FPC_MAX_FEE_PER_GAS

const TOKEN = AztecAddress.fromFieldUnsafe(new Fr(0x7012n))
const BROADCASTER = AztecAddress.fromFieldUnsafe(new Fr(0x51a0n))
const REGISTRY = "0x00000000000000000000000000000000000eeee1" as Hex
const NAME_PORTAL = "0x00000000000000000000000000000000000eeee4" as Hex
const FACTORY = "0x00000000000000000000000000000000000eeee2" as Hex
const IMPLEMENTATION = "0x00000000000000000000000000000000000eeee3" as Hex
/** An uncompressed secp256k1 public key; the config only splits it into field halves. */
const DOMAIN_OWNER_PUB_KEY =
  ("0x04ba5734d8f7091719471e7f7ed6b9df170dc70cc661ca05e688601ad984f068b0" +
    "d67351e5f06073092499336ab0839ef8a521afd334e53807205fa2f08eec74f4") as Hex

async function claimFpcArtifact() {
  const artifactJson = await import(
    "../../../contracts/src/artifacts/target/claim_fpc/claim_fpc-ClaimFPC.json",
    { with: { type: "json" } }
  )
  return loadContractArtifact(artifactJson.default as unknown as NoirCompiledContract)
}

/** The shipped rails (or `rails`) built against synthetic L1 pins — only the factory read touches L1. */
async function buildConfig(rails?: RailSpec[], maxFeePerGas = FEE) {
  return buildClaimFpcConfig({
    maxFeePerGas,
    ...(rails ? { rails } : {}),
    claimFpcArtifact: await claimFpcArtifact(),
    surface: await surface(),
    l1: { readContract: async () => IMPLEMENTATION } as unknown as PublicClient,
    registry: REGISTRY,
    namePortal: NAME_PORTAL,
    factory: FACTORY,
    chainId: 31337,
    domainOwnerPubKey: DOMAIN_OWNER_PUB_KEY,
  })
}

async function surface() {
  return {
    token: TOKEN,
    sipa: { broadcaster: BROADCASTER },
    artifacts: {
      token: await getHardcodedArtifact(DEFAULT_CONTRACTS.oxideToken),
      paylinkDirect: await getHardcodedArtifact(DEFAULT_CONTRACTS.paylinkDirect),
      paylinkEmail: await getHardcodedArtifact(DEFAULT_CONTRACTS.paylinkEmail),
      account: await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountAlpha),
      broadcaster: await getBroadcasterArtifact(),
    },
  }
}

const railSpec = (name: string) => {
  const spec = CLAIM_FPC_RAILS.find((rail) => rail.name === name)
  if (!spec) throw new Error(`no shipped rail named ${name}`)
  return spec
}

describe("ClaimFPC per-call policy entries", () => {
  it("prices every sponsorable call from the artifacts and the gas inventory", async () => {
    const entries = await buildClaimFpcPerCallEntries(await surface(), FEE)

    // Committed calls only: nothing open, and every budget derived.
    expect(entries.every((e) => e.kind === KIND_BY_ADDRESS || e.kind === KIND_BY_CLASS)).toBe(true)
    expect(entries.some((e) => e.kind === KIND_BY_ANY)).toBe(false)
    expect(entries.every((e) => e.max_fee > 0n)).toBe(true)

    // The oxide-bound entries name the addresses the deploy pinned, so a roll invalidates them.
    const byAddressTargets = entries
      .filter((e) => e.kind === KIND_BY_ADDRESS)
      .map((e) => e.target.toString())
    expect(new Set(byAddressTargets)).toEqual(
      new Set([TOKEN.toField().toString(), BROADCASTER.toField().toString()]),
    )

    // And they form a valid policy: distinct leaves, u128 budgets, one root.
    const policy = await buildClaimFpcPolicy(entries)
    expect(policy.witnesses).toHaveLength(entries.length)
  }, 30_000)

  it("commits the email exit selector separately from the direct exit", async () => {
    const inputs = await surface()
    const entries = await buildClaimFpcPerCallEntries(inputs, FEE)
    const emailClass = (await getContractClassFromArtifact(inputs.artifacts.paylinkEmail)).id
    const fn = inputs.artifacts.paylinkEmail.functions.find((f) => f.name === "claim_to_l1")!
    const selector = (
      await FunctionSelector.fromNameAndParameters(fn.name, fn.parameters)
    ).toField()
    const exit = entries.find(
      (e) => e.kind === KIND_BY_CLASS && e.target.equals(emailClass) && e.selector.equals(selector),
    )
    expect(exit).toBeDefined()
    expect(exit!.max_fee).toBeGreaterThan(0n)
  })
})

describe("ClaimFPC shipped rails", () => {
  it("bounds the registration rail by its allowance, not its call set", async () => {
    // One batch ever, of whatever the registration flow needs — the cheap NameClaim is paid for by
    // the single use, not by freezing the call set.
    const spec = railSpec(CLAIM_FPC_RAIL_REGISTRATION_BROADCAST)
    expect(spec.maxTx).toBe(1)
    expect(spec.refillPeriod).toBe(0n)

    // Same single leaf as every other shipped rail; only the allowance separates them.
    const entries = await buildClaimFpcRailEntries(
      spec,
      await surface(),
      await claimFpcArtifact(),
      FEE,
    )
    expect(entries.map((e) => e.kind)).toEqual([KIND_BY_ANY])
    expect(entries[0]!.max_fee).toBeGreaterThan(0n)
  })

  it("keeps the product's flows on the open rail, with a daily refill", async () => {
    const spec = railSpec(CLAIM_FPC_RAIL_REGISTERED)
    expect(spec.refillPeriod).toBe(86400n)
    expect(spec.maxTx).toBeGreaterThan(1)

    // One leaf, and it already reaches `gift_voucher`: BY_ANY does not exempt the FPC's own calls.
    const artifact = await claimFpcArtifact()
    const entries = await buildClaimFpcRailEntries(spec, await surface(), artifact, FEE)
    expect(entries.map((e) => e.kind)).toEqual([KIND_BY_ANY])

    // A per-call deployment has no BY_ANY leaf, so it commits the gift explicitly, at the gift's
    // own measured marginal rather than the flat per-batch caps.
    const perCall = await buildClaimFpcRailEntries(
      { ...spec, policy: "per-call" },
      await surface(),
      artifact,
      FEE,
    )
    const gift = artifact.functions.find((f) => f.name === "gift_voucher")!
    expect(perCall[perCall.length - 1]).toEqual({
      kind: KIND_BY_SELF,
      target: Fr.ZERO,
      selector: (
        await FunctionSelector.fromNameAndParameters(gift.name, gift.parameters)
      ).toField(),
      max_fee: expect.any(BigInt),
    })
    expect(perCall[perCall.length - 1]!.max_fee).toBeLessThan(entries[0]!.max_fee)
  })

  it("enters the voucher rail by gift alone, with the open rail's own policy and no refill", async () => {
    const spec = railSpec(CLAIM_FPC_RAIL_VOUCHER)
    expect(spec.gate).toBe("none")
    expect(spec.refillPeriod).toBe(0n)
    expect(spec.maxTx).toBe(1)

    // A voucher is one of the gifter's own transactions handed over: same leaves, same budgets.
    const entries = await buildClaimFpcRailEntries(
      spec,
      await surface(),
      await claimFpcArtifact(),
      FEE,
    )
    const open = await buildClaimFpcRailEntries(
      railSpec(CLAIM_FPC_RAIL_REGISTERED),
      await surface(),
      await claimFpcArtifact(),
      FEE,
    )
    expect(entries).toEqual(open)
  })

  it("admits the open rail on the portal's message and the strict one on a NameClaim", () => {
    // A NameClaim says nothing about whether the user paid for their tag, so it buys only the
    // one-shot broadcast. Everything the product sponsors waits for the registration message.
    expect(railSpec(CLAIM_FPC_RAIL_REGISTERED).gate).toBe("registration")
    expect(railSpec(CLAIM_FPC_RAIL_REGISTRATION_BROADCAST).gate).toBe("nameClaim")
  })

  it("orders the rails so a client resolving a name gets a stable id", () => {
    expect(CLAIM_FPC_RAILS.map((rail) => rail.name)).toEqual([
      CLAIM_FPC_RAIL_REGISTRATION_BROADCAST,
      CLAIM_FPC_RAIL_REGISTERED,
      CLAIM_FPC_RAIL_VOUCHER,
    ])
  })
})

describe("ClaimFPC built config", () => {
  it("pins the oxide name portal as the L1 sender the registration gate accepts", async () => {
    const { config } = await buildConfig()
    expect(config.name_portal_address.toString()).toBe(new Fr(BigInt(NAME_PORTAL)).toString())
  })

  it("points the open rail's gate selector at the contract's registration gate", async () => {
    const { config, policyManifest } = await buildConfig()
    const artifact = await claimFpcArtifact()
    const railId = policyManifest.rails.findIndex((rail) => rail.name === CLAIM_FPC_RAIL_REGISTERED)
    expect(policyManifest.rails[railId]!.gate).toBe("registration")
    expect(config.rails[railId]!.gate_selector.toString()).toBe(
      (await gateSelector(artifact, "registration")).toField().toString(),
    )
    // The two gates are different functions, so the two rails cannot be confused for each other.
    expect(config.rails[0]!.gate_selector.toString()).toBe(
      (await gateSelector(artifact, "nameClaim")).toField().toString(),
    )
  })

  it("gives the voucher rail the closed-gate sentinel, which no function's selector is", async () => {
    const { config, policyManifest } = await buildConfig()
    const railId = policyManifest.rails.findIndex((rail) => rail.name === CLAIM_FPC_RAIL_VOUCHER)
    expect(policyManifest.rails[railId]!.gate).toBe("none")
    expect(config.rails[railId]!.gate_selector.toString()).toBe(
      new Fr(CLAIM_FPC_GATE_NONE).toString(),
    )
    expect(config.rails[railId]!.refill_period).toBe(0n)

    const artifact = await claimFpcArtifact()
    for (const fn of artifact.functions) {
      const selector = await FunctionSelector.fromNameAndParameters(fn.name, fn.parameters)
      expect(selector.toField().toString(), fn.name).not.toBe(
        new Fr(CLAIM_FPC_GATE_NONE).toString(),
      )
    }
  })

  it("prices the config, every rail and the published manifest at the target's fee", async () => {
    const fee = 10n ** 15n
    const { config, policyManifest } = await buildConfig(undefined, fee)
    expect(config.max_fee_per_da_gas).toBe(fee)
    expect(config.max_fee_per_l2_gas).toBe(fee)
    expect(policyManifest.maxFeePerGas).toBe(fee.toString())
    const caps = BigInt(CLAIM_FPC_MAX_BATCH_DA_GAS + CLAIM_FPC_MAX_BATCH_L2_GAS) * fee
    expect(policyManifest.rails.map((rail) => rail.policy.entries[0]!.maxFee)).toEqual(
      policyManifest.rails.map(() => caps.toString()),
    )
  })

  it.each([
    [undefined, CLAIM_FPC_MAX_FEE_PER_GAS],
    ["", CLAIM_FPC_MAX_FEE_PER_GAS],
    ["1000000000000000", 10n ** 15n],
  ])("reads the target's fee %j as %s", (raw, fee) => {
    expect(claimFpcMaxFeePerGas(raw)).toBe(fee)
  })

  it.each([
    "0",
    "-1",
    "1e15",
    "0x10",
    (2n ** 128n).toString(),
    // Fits the batch caps alone, but the circuit adds its own overhead to that budget in a u128.
    (
      (2n ** 128n - 1n) /
      BigInt(CLAIM_FPC_MAX_BATCH_DA_GAS + CLAIM_FPC_MAX_BATCH_L2_GAS)
    ).toString(),
  ])("refuses the fee %j", (raw) => {
    expect(() => claimFpcMaxFeePerGas(raw)).toThrow(/CLAIM_FPC_MAX_FEE_PER_GAS/)
  })

  it("refuses a rail with no gate that refills", async () => {
    // A refill would grow one gifted note into the rail's whole allowance in a stranger's hands.
    const voucher = railSpec(CLAIM_FPC_RAIL_VOUCHER)
    await expect(buildConfig([{ ...voucher, refillPeriod: 86400n }])).rejects.toThrow(/no gate/)
    await expect(buildConfig([voucher])).resolves.toBeDefined()
  })
})
