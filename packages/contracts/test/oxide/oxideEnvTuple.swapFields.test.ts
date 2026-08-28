/**
 * extractOxideEnvTuple — coverage for the swap-on-withdraw pair: `current.swapEscrowFactory` and
 * `current.swapRelayerTip`. Both are deployment-coupled (the factory's CREATE2 escrows commit to
 * per-deployment token/router addresses; the tip tracks that deployment's gas break-even), so
 * `current`-only like `pool` — mirrors oxideEnvTuple.sipaFields.test.ts.
 */

import { describe, it, expect } from "vitest"
import { readFileSync } from "fs"
import { fileURLToPath } from "url"
import { dirname, resolve } from "path"
import { extractOxideEnvTuple } from "@obsidion/core/oxide"

const __dirname = dirname(fileURLToPath(import.meta.url))
const fixture = JSON.parse(readFileSync(resolve(__dirname, "fixtures/manifest.json"), "utf-8"))

const VALID_CURRENT = {
  version: "v4",
  gitSha: "d860a516a3ca81f0db66e876c5f873822fd76913",
  timestamp: "2026-07-02T09:42:29.000Z",
  portal: "0x711Ccbbd6C3dCA31989F303Fb02Dc8793A7B1CCc",
  l2Token: "0x1e3946ea94b923f81e234eae1f8428873771588422e4f1002e6cea39162a04db",
  enclaveUrl: "http://54.144.26.3:8080/rpc",
  rollupVersion: "4127419662",
}

const SWAP_ESCROW_FACTORY = "0x35Ac1eBBeFDa199e0Ac1b4c8dAd88e64a1D67AcA"
const SWAP_RELAYER_TIP = "5000000000000000000"
const TOKEN = "0x4cf7d9ef6ea6cbd3b008c9eb50bbe63b107b2d2e"

const manifest = (shared: Record<string, unknown>, current: Record<string, unknown> = {}) => ({
  schemaVersion: "2",
  shared,
  versions: { v4: { current: { ...VALID_CURRENT, ...current } } },
})

describe("extractOxideEnvTuple — swap-on-withdraw fields", () => {
  it("parses current.swapEscrowFactory", () => {
    const { tuple } = extractOxideEnvTuple(
      manifest({ token: TOKEN }, { swapEscrowFactory: SWAP_ESCROW_FACTORY }),
      "v4",
    )
    expect(tuple.swapEscrowFactory).toBe(SWAP_ESCROW_FACTORY)
  })

  it("leaves it undefined when absent, without disturbing the base parse", () => {
    const { tuple } = extractOxideEnvTuple(manifest({ token: TOKEN }), "v4")
    expect(tuple.swapEscrowFactory).toBeUndefined()
    expect(tuple.portal).toBe(VALID_CURRENT.portal)
  })

  it("is current-only: a stray shared.swapEscrowFactory is ignored", () => {
    const { tuple } = extractOxideEnvTuple(
      manifest({ token: TOKEN, swapEscrowFactory: SWAP_ESCROW_FACTORY }),
      "v4",
    )
    expect(tuple.swapEscrowFactory).toBeUndefined()
  })

  it("parses current.swapRelayerTip", () => {
    const { tuple } = extractOxideEnvTuple(
      manifest({ token: TOKEN }, { swapRelayerTip: SWAP_RELAYER_TIP }),
      "v4",
    )
    expect(tuple.swapRelayerTip).toBe(SWAP_RELAYER_TIP)
  })

  it("keeps swapRelayerTip current-only too", () => {
    const { tuple } = extractOxideEnvTuple(
      manifest({ token: TOKEN, swapRelayerTip: SWAP_RELAYER_TIP }),
      "v4",
    )
    expect(tuple.swapRelayerTip).toBeUndefined()
  })

  it("parses the additively-extended canonical fixture (cross-suite parity)", () => {
    const { tuple } = extractOxideEnvTuple(fixture, "v4")
    expect(tuple.swapEscrowFactory).toBe(SWAP_ESCROW_FACTORY)
  })
})
