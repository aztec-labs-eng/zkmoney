import { describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"

import { assertClaimFpcConfigMatches } from "../src/deploy.js"

const FPC = AztecAddress.fromFieldUnsafe(new Fr(0x0c358cn))
const MANIFEST_FACTORY = 0x4cdcb56943088919e881f8d00a6db9083ef3b788n
const BOUND_FACTORY = 0x2222222222222222222222222222222222222222n

const config = (factory: bigint) => ({
  factory_address: factory,
  implementation_address: 0x1111n,
  max_daily_tx: 100n,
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
    ).toThrow(/0x4cdcb56943088919e881f8d00a6db9083ef3b788.*0x2222222222222222222222222222222222222222/s)
  })

  it("names the coordinated roll: new salt, FPCFunderDAI, fresh instance", () => {
    expect(() =>
      assertClaimFpcConfigMatches(config(MANIFEST_FACTORY), config(BOUND_FACTORY), FPC),
    ).toThrow(/fresh ClaimFPC salt from oxide.*FPCFunderDAI.*new instance/s)
  })

  it("keeps the plain drift message for non-factory drift", () => {
    const intended = config(MANIFEST_FACTORY)
    const onchain = { ...config(MANIFEST_FACTORY), max_daily_tx: 7n }
    expect(() => assertClaimFpcConfigMatches(intended, onchain, FPC)).toThrow(
      /config drifted \(max_daily_tx\)/,
    )
    expect(() => assertClaimFpcConfigMatches(intended, onchain, FPC)).not.toThrow(/FPCFunderDAI/)
  })
})
