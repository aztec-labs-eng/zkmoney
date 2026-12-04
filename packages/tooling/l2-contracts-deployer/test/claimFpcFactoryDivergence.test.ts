import { describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { Fr } from "@aztec-labs/aztec.js/fields"

import { assertClaimFpcConfigMatches } from "../src/claimFpcConfig.js"

const FPC = AztecAddress.fromFieldUnsafe(new Fr(0x0c358cn))
const MANIFEST_FACTORY = 0x4cdcb56943088919e881f8d00a6db9083ef3b788n
const BOUND_FACTORY = 0x2222222222222222222222222222222222222222n

const rails = (maxTx = 100n) => [
  { gate_selector: 0xa1n, policy_root: 0xb1n, max_tx: 1n, refill_period: 0n },
  { gate_selector: 0xa2n, policy_root: 0xb2n, max_tx: maxTx, refill_period: 86_400n },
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

  it("names the coordinated roll: new salt, FPCFunderDAI, fresh instance", () => {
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
    expect(() => assertClaimFpcConfigMatches(intended, onchain, FPC)).not.toThrow(/FPCFunderDAI/)
  })

  it("sees a rail whose allowance or policy drifted, not just the top-level fields", () => {
    // A live FPC bound to a rail nobody intended still answers every entrypoint — the drift check
    // is the only thing between that and a silently wrong sponsorship offer.
    const intended = config(MANIFEST_FACTORY)
    for (const onchainRails of [
      rails(7n),
      [rails()[0]!, { ...rails()[1]!, policy_root: 0xb9n }],
      [rails()[0]!, { ...rails()[1]!, refill_period: 0n }],
      [rails()[0]!, { ...rails()[1]!, gate_selector: 0xa9n }],
      // Rail order IS the rail_id every client resolves against.
      [rails()[1]!, rails()[0]!],
      [rails()[0]!],
    ]) {
      expect(() =>
        assertClaimFpcConfigMatches(intended, { ...intended, rails: onchainRails }, FPC),
      ).toThrow(/config drifted \(rails\)/)
    }
  })

  it("no-ops when every rail matches, whatever the leaf types", () => {
    // `get_config` decodes u32/u64 as numbers where the intended config holds bigints.
    const onchain = {
      ...config(MANIFEST_FACTORY),
      rails: rails().map((rail) => ({ ...rail, max_tx: Number(rail.max_tx) })),
    }
    expect(() => assertClaimFpcConfigMatches(config(MANIFEST_FACTORY), onchain, FPC)).not.toThrow()
  })
})
