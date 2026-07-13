/**
 * extractOxideEnvTuple + assertProdOxideTuple — the strict mainnet (prod.json)
 * gate: the full required-field schema (incl. numeric rollupVersion) plus a
 * fatal same-sha gitSha check. Off by default (testnet/staging/dev/sandbox pass
 * the lenient extractor unchanged); on only when a caller opts in via
 * { requireProdSchema, expectedGitSha } — the mainnet OxideEnvRegistryClient and
 * the mobile shared manifest loader.
 */

import { describe, it, expect } from "vitest"
import {
  OxideManifestValidationError,
  assertProdOxideTuple,
  extractOxideEnvTuple,
} from "@obsidion/core/oxide"

const EXPECTED_SHA = "3e22bc848458039c94b406de93075581e00177e5"

// A prod-shaped `current` block: base attestation tuple + the current-only prod
// fields (pool / l2SipaBroadcaster).
const PROD_CURRENT = {
  version: "v4",
  gitSha: EXPECTED_SHA,
  timestamp: "2026-06-30T14:36:14.825Z",
  portal: "0xe9431B5A348CF701f10a707c10F71d3A3b8fDB70",
  l2Token: "0x095dbd2ca68a79e98182f7fd9103d361361044df646999f20ca6523437fde0c3",
  enclaveUrl: "http://54.144.26.3:8080/rpc",
  rollupVersion: "4127419662",
  pool: "0x1111111111111111111111111111111111111111",
  l2SipaBroadcaster: "0x2222222222222222222222222222222222222222",
}

// The `shared` block carrying the AA/ENS + shared prod fields.
const PROD_SHARED = {
  token: "0x4cf7d9ef6ea6cbd3b008c9eb50bbe63b107b2d2e",
  registry: "0x239474855dff1eb58dca3ee877d599e3c6bd0bd2",
  accountFactory: "0xb22f566d8dc7b00d26fe4269e671a4afddce4999",
  entryPoint: "0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108",
  ensDomain: "oxide.eth",
  depositFeeStore: "0x3333333333333333333333333333333333333333",
  resolverGatewayUrl: "https://resolver.oxide.example/gateway",
}

const prodManifest = () => ({
  schemaVersion: "2",
  shared: { ...PROD_SHARED } as Record<string, unknown>,
  versions: { v4: { current: { ...PROD_CURRENT } as Record<string, unknown> } },
})

// Token/portal-only (staging-shaped): missing every prod field.
const leanManifest = () => ({
  schemaVersion: "2",
  shared: { token: PROD_SHARED.token },
  versions: {
    v4: {
      current: {
        version: "v4",
        gitSha: EXPECTED_SHA,
        timestamp: PROD_CURRENT.timestamp,
        portal: PROD_CURRENT.portal,
        l2Token: PROD_CURRENT.l2Token,
        enclaveUrl: PROD_CURRENT.enclaveUrl,
        rollupVersion: PROD_CURRENT.rollupVersion,
      },
    },
  },
})

const PROD_OPTS = { requireProdSchema: true, expectedGitSha: EXPECTED_SHA }

describe("extractOxideEnvTuple — mainnet prod gate", () => {
  it("accepts a prod-shaped manifest with a matching gitSha (no throw)", () => {
    const { tuple } = extractOxideEnvTuple(prodManifest(), "v4", PROD_OPTS)
    expect(tuple.registry).toBe(PROD_SHARED.registry)
    expect(tuple.pool).toBe(PROD_CURRENT.pool)
    expect(tuple.l2SipaBroadcaster).toBe(PROD_CURRENT.l2SipaBroadcaster)
    expect(tuple.resolverGatewayUrl).toBe(PROD_SHARED.resolverGatewayUrl)
  })

  it("rejects a token/portal-only manifest under the prod gate", () => {
    expect(() => extractOxideEnvTuple(leanManifest(), "v4", PROD_OPTS)).toThrow(
      OxideManifestValidationError,
    )
  })

  it("does NOT reject the same lean manifest with no opts (backward-compatible)", () => {
    expect(() => extractOxideEnvTuple(leanManifest(), "v4")).not.toThrow()
    const { tuple } = extractOxideEnvTuple(leanManifest(), "v4")
    expect(tuple.registry).toBeUndefined()
  })

  it("rejects a manifest missing a required prod field (registry)", () => {
    const m = prodManifest()
    delete m.shared.registry
    expect(() => extractOxideEnvTuple(m, "v4", PROD_OPTS)).toThrow(/registry/)
  })

  it("rejects a missing / non-numeric rollupVersion under the prod gate", () => {
    const m = prodManifest()
    m.versions.v4.current.rollupVersion = "not-a-number"
    expect(() => extractOxideEnvTuple(m, "v4", PROD_OPTS)).toThrow(/rollupVersion/)
  })

  it("rejects a gitSha mismatch even when the version string matches", () => {
    expect(() =>
      extractOxideEnvTuple(prodManifest(), "v4", {
        requireProdSchema: true,
        expectedGitSha: "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
      }),
    ).toThrow(/gitSha/)
  })
})

describe("assertProdOxideTuple — cached-tuple gate", () => {
  it("passes a fully-populated tuple with matching gitSha", () => {
    const { tuple } = extractOxideEnvTuple(prodManifest(), "v4")
    expect(() => assertProdOxideTuple(tuple, PROD_OPTS)).not.toThrow()
  })

  it("throws on a cached tuple whose gitSha drifted", () => {
    const { tuple } = extractOxideEnvTuple(prodManifest(), "v4")
    expect(() =>
      assertProdOxideTuple(tuple, {
        requireProdSchema: true,
        expectedGitSha: "0000000000000000000000000000000000000000",
      }),
    ).toThrow(OxideManifestValidationError)
  })
})
