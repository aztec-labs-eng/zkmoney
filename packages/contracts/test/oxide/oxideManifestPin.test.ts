/**
 * assertOxideManifestPin + the extractOxideEnvTuple `{ manifestPin }` gate
 * (ULT-308). The env-registry manifest is applied after STRUCTURAL validation
 * only — no signature, no address pin — so on testnet a swapped
 * portal/token/l2Token flows into deposit CREATE2 + the TEE signer and can
 * redirect funds. The pin closes that cascade: the load-bearing tuple addresses
 * are compared, case-insensitively, against values baked into the binary, and a
 * mismatch fails closed (`OxideManifestValidationError`) REGARDLESS of
 * requireProdSchema, so it protects testnet, not just mainnet.
 */

import { describe, it, expect } from "vitest"
import {
  OxideManifestValidationError,
  assertOxideManifestPin,
  extractOxideEnvTuple,
} from "@obsidion/core/oxide"
import type { OxideEnvTuple, OxideManifestPin } from "@obsidion/core/types"

const PIN: OxideManifestPin = {
  portal: "0xd0f9d0c24acd6374a654c61cb2662e6250cdb4f1",
  token: "0x163a94b604dfcee8fac53ea6d24db032e8f5cd6b",
  l2Token: "0x0c633683d7c5fa6559f0f57839ddc2976dc9d0fa5ffa2329a9a9905f820e7517",
}

// A staging-shaped manifest whose three load-bearing addresses match PIN.
const pinnedManifest = () => ({
  schemaVersion: "2",
  shared: { token: PIN.token },
  versions: {
    v4: {
      current: {
        version: "v4",
        gitSha: "6f6eb28bc612bf116c58d29a07145a6648dd1ba1",
        timestamp: "2026-05-25T01:07:44.436Z",
        portal: PIN.portal,
        l2Token: PIN.l2Token,
        enclaveUrl: "http://54.235.34.228:8080/rpc",
        rollupVersion: "4127419662",
      } as Record<string, unknown>,
    },
  },
})

// A minimal tuple carrying just the three pinned fields, for the unit tests.
const tupleWith = (over: Partial<OxideEnvTuple> = {}): OxideEnvTuple =>
  ({
    version: "v4",
    gitSha: "",
    timestamp: "2026-05-25T01:07:44.436Z",
    portal: PIN.portal,
    token: PIN.token,
    l2Token: PIN.l2Token,
    enclaveUrl: "http://54.235.34.228:8080/rpc",
    pcr0: "",
    rollupVersion: "",
    ...over,
  }) as OxideEnvTuple

describe("assertOxideManifestPin", () => {
  it("returns (no throw) when all three addresses match the pin", () => {
    expect(() => assertOxideManifestPin(tupleWith(), PIN)).not.toThrow()
  })

  it("matches case-insensitively (checksummed tuple vs lowercase pin)", () => {
    const checksummed = tupleWith({
      portal: PIN.portal.toUpperCase().replace("0X", "0x"),
      token: PIN.token.toUpperCase().replace("0X", "0x"),
      l2Token: PIN.l2Token.toUpperCase().replace("0X", "0x"),
    })
    expect(() => assertOxideManifestPin(checksummed, PIN)).not.toThrow()
  })

  it("throws naming portal when portal mismatches", () => {
    const t = tupleWith({ portal: "0x37b19a128ee7cd86c674a38aa0976d81a765e4c4" })
    expect(() => assertOxideManifestPin(t, PIN)).toThrow(OxideManifestValidationError)
    expect(() => assertOxideManifestPin(t, PIN)).toThrow(/portal/)
  })

  it("throws naming token when token mismatches", () => {
    const t = tupleWith({ token: "0x910a5a136c89ecd03f469b0a23e7443da5e3b570" })
    expect(() => assertOxideManifestPin(t, PIN)).toThrow(/token/)
  })

  it("throws naming l2Token when l2Token mismatches", () => {
    const t = tupleWith({
      l2Token: "0x135f595fd01bfce732ca21524369439d85068b287737bd16a9165c367280c068",
    })
    expect(() => assertOxideManifestPin(t, PIN)).toThrow(/l2Token/)
  })
})

describe("extractOxideEnvTuple — { manifestPin } gate", () => {
  it("passes a manifest whose three addresses match the pin", () => {
    const { tuple } = extractOxideEnvTuple(pinnedManifest(), "v4", { manifestPin: PIN })
    expect(tuple.portal).toBe(PIN.portal)
    expect(tuple.token).toBe(PIN.token)
    expect(tuple.l2Token).toBe(PIN.l2Token)
  })

  it("passes when the manifest carries checksummed addresses (case-insensitive)", () => {
    const m = pinnedManifest()
    m.versions.v4.current.portal = PIN.portal.toUpperCase().replace("0X", "0x")
    m.shared.token = PIN.token.toUpperCase().replace("0X", "0x")
    expect(() => extractOxideEnvTuple(m, "v4", { manifestPin: PIN })).not.toThrow()
  })

  it("rejects a swapped portal, naming the field", () => {
    const m = pinnedManifest()
    m.versions.v4.current.portal = "0x37b19a128ee7cd86c674a38aa0976d81a765e4c4"
    expect(() => extractOxideEnvTuple(m, "v4", { manifestPin: PIN })).toThrow(
      OxideManifestValidationError,
    )
    expect(() => extractOxideEnvTuple(m, "v4", { manifestPin: PIN })).toThrow(/portal/)
  })

  it("rejects a swapped token, naming the field", () => {
    const m = pinnedManifest()
    m.shared.token = "0x910a5a136c89ecd03f469b0a23e7443da5e3b570"
    expect(() => extractOxideEnvTuple(m, "v4", { manifestPin: PIN })).toThrow(/token/)
  })

  it("rejects a swapped l2Token, naming the field", () => {
    const m = pinnedManifest()
    m.versions.v4.current.l2Token =
      "0x135f595fd01bfce732ca21524369439d85068b287737bd16a9165c367280c068"
    expect(() => extractOxideEnvTuple(m, "v4", { manifestPin: PIN })).toThrow(/l2Token/)
  })

  it("enforces the pin even without requireProdSchema (protects testnet, not just mainnet)", () => {
    const m = pinnedManifest()
    m.versions.v4.current.portal = "0x37b19a128ee7cd86c674a38aa0976d81a765e4c4"
    // No requireProdSchema — the lenient testnet/staging posture must still reject.
    expect(() => extractOxideEnvTuple(m, "v4", { manifestPin: PIN })).toThrow(/portal/)
  })

  it("is a no-op when no manifestPin is supplied (backward-compatible)", () => {
    const m = pinnedManifest()
    m.versions.v4.current.portal = "0x37b19a128ee7cd86c674a38aa0976d81a765e4c4"
    expect(() => extractOxideEnvTuple(m, "v4")).not.toThrow()
  })
})
