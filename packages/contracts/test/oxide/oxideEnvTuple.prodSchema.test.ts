/**
 * extractOxideEnvTuple + assertProdOxideTuple — the strict mainnet (prod.json)
 * gate: every a1/SIPA/fee address present as a well-formed NON-ZERO address
 * (L1 or L2 per field), an http(s) resolverGatewayUrl, a numeric rollupVersion,
 * and a fatal same-sha gitSha check. `accountFactory`/`entryPoint`/`ensDomain`
 * are NOT required (the app hardcodes entryPoint/ensDomain and self-deploys the
 * factory). Off by default (testnet/staging/dev/sandbox pass the lenient
 * extractor unchanged); on only when a caller opts in via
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
const ZERO_L1 = "0x0000000000000000000000000000000000000000"
const ZERO_L2 = `0x${"0".repeat(64)}`
// Non-zero but wrong-space fixtures: an L1-shaped (40-hex) and an L2-shaped
// (64-hex) value, to prove each required field rejects the wrong address space.
const L1_SHAPED = `0x${"a".repeat(40)}`
const L2_SHAPED = `0x${"a".repeat(64)}`

// A prod-shaped `current` block: base attestation tuple + the current-only prod
// fields (pool is L1, l2SipaBroadcaster is L2).
const PROD_CURRENT = {
  version: "v4",
  gitSha: EXPECTED_SHA,
  timestamp: "2026-06-30T14:36:14.825Z",
  portal: "0xe9431B5A348CF701f10a707c10F71d3A3b8fDB70",
  l2Token: "0x095dbd2ca68a79e98182f7fd9103d361361044df646999f20ca6523437fde0c3",
  enclaveUrl: "http://54.144.26.3:8080/rpc",
  rollupVersion: "4127419662",
  pool: "0x1111111111111111111111111111111111111111",
  l2SipaBroadcaster: "0x2222222222222222222222222222222222222222222222222222222222222222",
}

// The `shared` block carrying the AA/ENS + shared prod fields. accountFactory /
// entryPoint / ensDomain are present but NOT gate-required.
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

  it("accepts a manifest with accountFactory/entryPoint/ensDomain absent (not gate-required)", () => {
    const m = prodManifest()
    delete m.shared.accountFactory
    delete m.shared.entryPoint
    delete m.shared.ensDomain
    expect(() => extractOxideEnvTuple(m, "v4", PROD_OPTS)).not.toThrow()
  })

  it("accepts a manifest with accountFactory/entryPoint zero (as on real prod.json)", () => {
    const m = prodManifest()
    m.shared.accountFactory = ZERO_L1
    m.shared.entryPoint = ZERO_L1
    m.shared.ensDomain = ""
    expect(() => extractOxideEnvTuple(m, "v4", PROD_OPTS)).not.toThrow()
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

  it("rejects a zero-address required field", () => {
    for (const [key, zero] of [
      ["registry", ZERO_L1],
      ["depositFeeStore", ZERO_L1],
      ["token", ZERO_L1],
    ] as const) {
      const m = prodManifest()
      m.shared[key] = zero
      expect(() => extractOxideEnvTuple(m, "v4", PROD_OPTS)).toThrow(new RegExp(key))
    }
    for (const [key, zero] of [
      ["pool", ZERO_L1],
      ["portal", ZERO_L1],
      ["l2SipaBroadcaster", ZERO_L2],
      ["l2Token", ZERO_L2],
    ] as const) {
      const m = prodManifest()
      m.versions.v4.current[key] = zero
      expect(() => extractOxideEnvTuple(m, "v4", PROD_OPTS)).toThrow(new RegExp(key))
    }
  })

  it("rejects a malformed non-zero required field (wrong length or wrong address space)", () => {
    // L1 fields reject an L2-shaped (64-hex) value and a truncated one.
    for (const [key, loc] of [
      ["registry", "shared"],
      ["pool", "current"],
      ["depositFeeStore", "shared"],
      ["token", "shared"],
      ["portal", "current"],
    ] as const) {
      for (const bad of [L2_SHAPED, "0x1234"]) {
        const m = prodManifest()
        if (loc === "shared") m.shared[key] = bad
        else m.versions.v4.current[key] = bad
        expect(() => extractOxideEnvTuple(m, "v4", PROD_OPTS)).toThrow(new RegExp(key))
      }
    }
    // L2 fields reject an L1-shaped (40-hex) value and a truncated one.
    for (const key of ["l2SipaBroadcaster", "l2Token"] as const) {
      for (const bad of [L1_SHAPED, "0x1234"]) {
        const m = prodManifest()
        m.versions.v4.current[key] = bad
        expect(() => extractOxideEnvTuple(m, "v4", PROD_OPTS)).toThrow(new RegExp(key))
      }
    }
  })

  it("rejects a non-http resolverGatewayUrl under the prod gate", () => {
    const m = prodManifest()
    m.shared.resolverGatewayUrl = "not-a-url"
    expect(() => extractOxideEnvTuple(m, "v4", PROD_OPTS)).toThrow(/resolverGatewayUrl/)
  })

  it("rejects a missing / non-numeric rollupVersion under the prod gate", () => {
    const m = prodManifest()
    m.versions.v4.current.rollupVersion = "not-a-number"
    expect(() => extractOxideEnvTuple(m, "v4", PROD_OPTS)).toThrow(/rollupVersion/)
  })

  // The swap stack is optional, so absence must stay lenient — but a zero placeholder would send
  // the burn to a CREATE2 escrow derived from factory 0x0, which nothing can ever deploy.
  it("accepts a manifest with swapEscrowFactory absent (the swap stack is optional)", () => {
    expect(() => extractOxideEnvTuple(prodManifest(), "v4", PROD_OPTS)).not.toThrow()
  })

  it("rejects a zero or malformed swapEscrowFactory once published", () => {
    for (const bad of [ZERO_L1, L2_SHAPED, "0x1234"]) {
      const m = prodManifest()
      m.versions.v4.current.swapEscrowFactory = bad
      expect(() => extractOxideEnvTuple(m, "v4", PROD_OPTS)).toThrow(/swapEscrowFactory/)
    }
  })

  it("accepts a well-formed non-zero swapEscrowFactory", () => {
    const m = prodManifest()
    m.versions.v4.current.swapEscrowFactory = L1_SHAPED
    expect(() => extractOxideEnvTuple(m, "v4", PROD_OPTS)).not.toThrow()
  })

  // The tip IS the relayer's payout, so a zero or non-numeric one means the swap never executes.
  it("rejects a zero or non-numeric swapRelayerTip once published", () => {
    for (const bad of ["0", "000", "", "5.5", "5e18", "abc"]) {
      const m = prodManifest()
      m.versions.v4.current.swapRelayerTip = bad
      expect(() => extractOxideEnvTuple(m, "v4", PROD_OPTS)).toThrow(/swapRelayerTip/)
    }
  })

  it("accepts a positive decimal swapRelayerTip", () => {
    const m = prodManifest()
    m.versions.v4.current.swapRelayerTip = "5000000000000000000"
    expect(() => extractOxideEnvTuple(m, "v4", PROD_OPTS)).not.toThrow()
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

// Pins the exact field shapes of the LIVE mainnet manifest
// (https://d9eqr2iob6msp.cloudfront.net/prod.json) so a future L1-vs-L2
// misclassification fails here rather than on-device.
describe("extractOxideEnvTuple — live prod.json census", () => {
  const PROD_JSON_SHA = "c92f24e54e11222d5255e653d673851122cbbf04"
  const liveManifest = () => ({
    schemaVersion: "2",
    shared: {
      chainId: "1",
      registry: "0xee17cff830cd8344d3908c2e07f1a57d9605efb6",
      paymaster: ZERO_L1,
      accountFactory: ZERO_L1,
      depositFeeStore: "0x76186bfab616c3c7f5c8755456f5de0b85aa5601",
      entryPoint: ZERO_L1,
      token: "0x6440f144b7e50D6a8439336510312d2F54beB01D",
      ensDomain: "",
      resolverGatewayUrl: "https://d3nwk6ornhpukm.cloudfront.net/{sender}/{data}.json",
    } as Record<string, unknown>,
    versions: {
      v4: {
        current: {
          version: "v4",
          gitSha: PROD_JSON_SHA,
          timestamp: "2026-07-13T20:24:20.754Z",
          portal: "0x1E6142c98D83c8D14b09668d90583E940A646458",
          pool: "0x55021D52991974d60cdee55CB009C1b9d36c515A",
          l2Token: "0x2fbdc2a4303c9855eb39b14091d57cee8575692925ffbac5c7e3e1b1e62a20c8",
          l2SipaBroadcaster:
            "0x087a42cac485b38d91202fe949fb2933f20185ba7a2fb1de860500379b1350c8",
          enclaveUrl: "http://3.238.62.98:8080/rpc",
          rollupVersion: "2934756905",
        } as Record<string, unknown>,
      },
    },
  })

  it("accepts the live prod.json field shapes under the prod gate", () => {
    expect(() =>
      extractOxideEnvTuple(liveManifest(), "v4", {
        requireProdSchema: true,
        expectedGitSha: PROD_JSON_SHA,
      }),
    ).not.toThrow()
  })
})

describe("assertProdOxideTuple — the standalone mainnet gate", () => {
  it("passes a fully-populated tuple with matching gitSha", () => {
    const { tuple } = extractOxideEnvTuple(prodManifest(), "v4")
    expect(() => assertProdOxideTuple(tuple, PROD_OPTS)).not.toThrow()
  })

  it("throws on a tuple whose gitSha drifted", () => {
    const { tuple } = extractOxideEnvTuple(prodManifest(), "v4")
    expect(() =>
      assertProdOxideTuple(tuple, {
        requireProdSchema: true,
        expectedGitSha: "0000000000000000000000000000000000000000",
      }),
    ).toThrow(OxideManifestValidationError)
  })
})
