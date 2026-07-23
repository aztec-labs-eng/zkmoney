/**
 * extractOxideEnvTuple — coverage for the SIPA stealth-deposit fields:
 * `shared.{sipaFactory, depositFeeStore, resolverProofVerifier, resolverGatewayUrl}`
 * (sourced `shared ?? current`, like the AA/ENS block) and
 * `current.{pool, subsidyManager, l2SipaBroadcaster}` (deployment-coupled —
 * they roll with every redeploy — so `current`-only, like the attestation triple).
 *
 * Mirrors oxideEnvTuple.sharedAddresses.test.ts: inline manifests for the
 * shape/sourcing cases so the canonical fixture read stays with
 * oxideEnvRegistryClient.test.ts; one fixture-parse case locks the additive
 * fixture extension cross-suite.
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

/** The live `dev.json` SIPA surface (subset), split as the manifest carries it. */
const SHARED_SIPA = {
  token: "0x4cf7d9ef6ea6cbd3b008c9eb50bbe63b107b2d2e",
  sipaFactory: "0xd4e2f82e98580a159125e47e24690cd02e32a357",
  depositFeeStore: "0x6c5e28bf57af042295dd2614958da23c870f3b4c",
  resolverProofVerifier: "0x9e571441cd0d7d893b9643218c9acae1e19f0c7c",
  resolverGatewayUrl: "https://d1f430a0t5jubf.cloudfront.net/{sender}/{data}.json",
}

const CURRENT_SIPA = {
  pool: "0xE3DA16A0419FCa74BDeC9c7B318E51c61ec55AFb",
  subsidyManager: "0x6Ed42113fbC1645823662fe5F86f0608dEEc9294",
  l2SipaBroadcaster: "0x29c4d02a2e26828eb5efb19467719a8430b7993ce18f4a6506f79f6ce072f796",
}

const manifest = (shared: Record<string, unknown>, current: Record<string, unknown> = {}) => ({
  schemaVersion: "2",
  shared,
  versions: { v4: { current: { ...VALID_CURRENT, ...current } } },
})

describe("extractOxideEnvTuple — SIPA fields", () => {
  it("parses the four shared + three current SIPA fields (dev-shaped)", () => {
    const { tuple } = extractOxideEnvTuple(manifest(SHARED_SIPA, CURRENT_SIPA), "v4")
    expect(tuple.sipaFactory).toBe(SHARED_SIPA.sipaFactory)
    expect(tuple.depositFeeStore).toBe(SHARED_SIPA.depositFeeStore)
    expect(tuple.resolverProofVerifier).toBe(SHARED_SIPA.resolverProofVerifier)
    expect(tuple.resolverGatewayUrl).toBe(SHARED_SIPA.resolverGatewayUrl)
    expect(tuple.pool).toBe(CURRENT_SIPA.pool)
    expect(tuple.subsidyManager).toBe(CURRENT_SIPA.subsidyManager)
    expect(tuple.l2SipaBroadcaster).toBe(CURRENT_SIPA.l2SipaBroadcaster)
  })

  it("leaves all seven fields undefined when absent (staging-shaped)", () => {
    const { tuple } = extractOxideEnvTuple(manifest({ token: SHARED_SIPA.token }), "v4")
    expect(tuple.sipaFactory).toBeUndefined()
    expect(tuple.depositFeeStore).toBeUndefined()
    expect(tuple.resolverProofVerifier).toBeUndefined()
    expect(tuple.resolverGatewayUrl).toBeUndefined()
    expect(tuple.pool).toBeUndefined()
    expect(tuple.subsidyManager).toBeUndefined()
    expect(tuple.l2SipaBroadcaster).toBeUndefined()
    // existing fields unaffected by the additive parse
    expect(tuple.portal).toBe(VALID_CURRENT.portal)
    expect(tuple.token).toBe(SHARED_SIPA.token)
  })

  it("shared-sourced fields fall back to current (flat-manifest shape)", () => {
    const { tuple } = extractOxideEnvTuple(
      manifest(
        { token: SHARED_SIPA.token },
        {
          sipaFactory: SHARED_SIPA.sipaFactory,
          resolverGatewayUrl: SHARED_SIPA.resolverGatewayUrl,
        },
      ),
      "v4",
    )
    expect(tuple.sipaFactory).toBe(SHARED_SIPA.sipaFactory)
    expect(tuple.resolverGatewayUrl).toBe(SHARED_SIPA.resolverGatewayUrl)
  })

  it("deployment-coupled fields are current-only: a stray shared.pool is ignored", () => {
    const { tuple } = extractOxideEnvTuple(
      manifest({ token: SHARED_SIPA.token, pool: "0x9999999999999999999999999999999999999999" }),
      "v4",
    )
    expect(tuple.pool).toBeUndefined()
  })

  it("drops a malformed (non-string) shared.sipaFactory without throwing", () => {
    const { tuple } = extractOxideEnvTuple(
      manifest({ token: SHARED_SIPA.token, sipaFactory: 12345 }),
      "v4",
    )
    expect(tuple.sipaFactory).toBeUndefined()
  })

  it("parses the additively-extended canonical fixture (cross-suite parity)", () => {
    const { tuple } = extractOxideEnvTuple(fixture, "v4")
    expect(tuple.sipaFactory).toBe(SHARED_SIPA.sipaFactory)
    expect(tuple.depositFeeStore).toBe(SHARED_SIPA.depositFeeStore)
    expect(tuple.resolverProofVerifier).toBe(SHARED_SIPA.resolverProofVerifier)
    expect(tuple.resolverGatewayUrl).toBe(SHARED_SIPA.resolverGatewayUrl)
    expect(tuple.pool).toBe(CURRENT_SIPA.pool)
    expect(tuple.subsidyManager).toBe(CURRENT_SIPA.subsidyManager)
    expect(tuple.l2SipaBroadcaster).toBe(CURRENT_SIPA.l2SipaBroadcaster)
  })
})
