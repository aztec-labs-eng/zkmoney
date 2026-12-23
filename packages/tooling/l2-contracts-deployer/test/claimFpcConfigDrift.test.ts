/**
 * `assertClaimFpcConfigMatches` compares the config a deploy intends with what a live, configured
 * ClaimFPC returns from `get_config`. `configure` is one-shot, so a mismatch has no fix in place:
 * the check is all that keeps a deploy from publishing a config beside an instance without it.
 */
import { beforeAll, describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { decodeFromAbi, encodeArguments, getFunctionReturnType } from "@aztec-labs/stdlib/abi"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { ClaimFpcConfig } from "@obsidion/sdk"

import { assertClaimFpcConfigMatches } from "../src/claimFpcConfig.js"
import {
  NAME_PORTAL_RECIPIENT,
  TUPLE,
  buildConfig,
  shippedRailsWith,
  surface,
  withLeaves,
} from "./claimFpcHarness.js"

const FPC = AztecAddress.fromFieldUnsafe(new Fr(0x0c358cn))
const MANIFEST_FACTORY = 0x4cdcb56943088919e881f8d00a6db9083ef3b788n
const BOUND_FACTORY = 0x2222222222222222222222222222222222222222n

const rail = (overrides: Record<string, unknown> = {}) => ({
  gate_selector: 0xa2n,
  policy_root: 0xb2n,
  allowance: 500n,
  refill_period: 86_400n,
  max_aztec_per_gas: 10n,
  max_priority_aztec_per_gas: 2n,
  max_relay_tip: 250n,
  max_latency_tip: 400n,
  ...overrides,
})

const rails = () => [
  rail({ gate_selector: 0xa1n, policy_root: 0xb1n, allowance: 1_000n, max_latency_tip: 0n }),
  rail(),
]

const config = (factory: bigint) => ({
  factory_address: factory,
  implementation_address: 0x1111n,
  rails: rails(),
})

describe("assertClaimFpcConfigMatches — factory divergence", () => {
  it("no-ops when the bound factory matches the manifest", () => {
    expect(() =>
      assertClaimFpcConfigMatches(config(MANIFEST_FACTORY), config(MANIFEST_FACTORY), FPC),
    ).not.toThrow()
  })

  it("throws on a moved factory, naming both addresses", () => {
    expect(() =>
      assertClaimFpcConfigMatches(config(MANIFEST_FACTORY), config(BOUND_FACTORY), FPC),
    ).toThrow(
      /0x4cdcb56943088919e881f8d00a6db9083ef3b788.*0x2222222222222222222222222222222222222222/s,
    )
  })

  it("names the coordinated roll: new salt, FPC funder, fresh instance", () => {
    expect(() =>
      assertClaimFpcConfigMatches(config(MANIFEST_FACTORY), config(BOUND_FACTORY), FPC),
    ).toThrow(/fresh salt in the bridge's ClaimFPC seed.*FPC funder redeploy.*new instance/s)
  })

  it("keeps the plain drift message for non-factory drift", () => {
    const intended = config(MANIFEST_FACTORY)
    const onchain = { ...config(MANIFEST_FACTORY), implementation_address: 0x2222n }
    expect(() => assertClaimFpcConfigMatches(intended, onchain, FPC)).toThrow(
      /config drifted \(implementation_address\)/,
    )
    expect(() => assertClaimFpcConfigMatches(intended, onchain, FPC)).not.toThrow(/FPC funder/)
  })
})

describe("assertClaimFpcConfigMatches — rails", () => {
  it("sees a rail whose gate, policy, term or cap drifted, not just the top-level fields", () => {
    // A live FPC bound to a rail nobody intended still answers every entrypoint — the drift check
    // is the only thing between that and a silently wrong sponsorship offer.
    const intended = config(MANIFEST_FACTORY)
    const drifted = Object.keys(rail()).map((field) => [rails()[0]!, rail({ [field]: 0x99n })])
    for (const onchainRails of [
      ...drifted,
      // Rail order is the `rail_id` every client resolves against.
      [rails()[1]!, rails()[0]!],
      [rails()[0]!],
    ]) {
      expect(() =>
        assertClaimFpcConfigMatches(intended, { ...intended, rails: onchainRails }, FPC),
      ).toThrow(/config drifted \(rails\)/)
    }
  })

  it("no-ops when every rail matches, whatever the leaf types", () => {
    // A decoder may return a number where the intended config holds a bigint.
    const onchain = {
      ...config(MANIFEST_FACTORY),
      rails: rails().map((slot) => ({ ...slot, refill_period: Number(slot.refill_period) })),
    }
    expect(() => assertClaimFpcConfigMatches(config(MANIFEST_FACTORY), onchain, FPC)).not.toThrow()
  })
})

describe("assertClaimFpcConfigMatches — a built config", { timeout: 60_000 }, () => {
  let intended: ClaimFpcConfig

  beforeAll(async () => {
    ;({ config: intended } = await buildConfig())
  }, 120_000)

  /** `built` as a live instance returns it: encoded for `configure`, decoded as `get_config`. */
  async function onchain(built: ClaimFpcConfig): Promise<Record<string, unknown>> {
    const { claimFpcArtifact } = await surface()
    const abi = (name: string) => claimFpcArtifact.functions.find((fn) => fn.name === name)!
    const configure = abi("configure")
    const fields = encodeArguments(
      { ...configure, parameters: configure.parameters.filter(({ name }) => name === "config") },
      [built],
    )
    return decodeFromAbi(getFunctionReturnType(abi("get_config")), fields) as Record<
      string,
      unknown
    >
  }

  const asRecord = (built: ClaimFpcConfig) => built as unknown as Record<string, unknown>

  it("matches the instance it was configured on", async () => {
    const live = await onchain(intended)
    expect(() => assertClaimFpcConfigMatches(asRecord(intended), live, FPC)).not.toThrow()
  })

  it("sees an instance configured with another recipient, deadline or ledger", async () => {
    const live = await onchain(intended)
    for (const [member, value] of [
      [
        "name_portal_recipient",
        AztecAddress.fromFieldUnsafe(NAME_PORTAL_RECIPIENT.toField().add(Fr.ONE)),
      ],
      ["migration_claim_deadline", intended.migration_claim_deadline + 1n],
      ["relay_ledger", AztecAddress.fromFieldUnsafe(new Fr(BigInt(TUPLE.relayLedger) + 1n))],
    ] as const) {
      expect(
        () => assertClaimFpcConfigMatches({ ...asRecord(intended), [member]: value }, live, FPC),
        member,
      ).toThrow(`config drifted (${member})`)
    }
  })

  it("sees an instance whose rail has another term or leaf", async () => {
    const live = await onchain(intended)
    const variants = [
      shippedRailsWith("registered", (spec) => ({
        ...spec,
        maxLatencyTip: spec.maxLatencyTip + 1n,
      })),
      shippedRailsWith("registered", (spec) => withLeaves(spec, (leaves) => leaves.slice(0, -1))),
    ]
    for (const variant of variants) {
      const { config: changed } = await buildConfig({ rails: variant })
      expect(() => assertClaimFpcConfigMatches(asRecord(changed), live, FPC)).toThrow(
        "config drifted (rails)",
      )
    }
  })
})
