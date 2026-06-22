import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  APPLE_OIDC_ISSUER,
  GOOGLE_OIDC_ISSUER,
  OidcDiscoveryError,
  resolveJwksUri,
} from "../src/index.js"

function mockDiscoveryResponse(body: unknown, init?: { ok?: boolean; status?: number }): void {
  const ok = init?.ok ?? true
  vi.spyOn(globalThis, "fetch").mockResolvedValue({
    ok,
    status: init?.status ?? (ok ? 200 : 500),
    statusText: ok ? "OK" : "Error",
    json: async () => body,
  } as Response)
}

describe("resolveJwksUri", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("returns the jwks_uri for a valid Google discovery doc", async () => {
    mockDiscoveryResponse({
      issuer: GOOGLE_OIDC_ISSUER,
      jwks_uri: "https://www.googleapis.com/oauth2/v3/certs",
    })
    await expect(resolveJwksUri(GOOGLE_OIDC_ISSUER)).resolves.toBe(
      "https://www.googleapis.com/oauth2/v3/certs",
    )
  })

  it("returns the jwks_uri for a valid Apple discovery doc", async () => {
    mockDiscoveryResponse({
      issuer: APPLE_OIDC_ISSUER,
      jwks_uri: "https://appleid.apple.com/auth/keys",
    })
    await expect(resolveJwksUri(APPLE_OIDC_ISSUER)).resolves.toBe(
      "https://appleid.apple.com/auth/keys",
    )
  })

  it("rejects an issuer mismatch (fail closed)", async () => {
    mockDiscoveryResponse({
      issuer: "https://accounts.evil.com",
      jwks_uri: "https://www.googleapis.com/oauth2/v3/certs",
    })
    await expect(resolveJwksUri(GOOGLE_OIDC_ISSUER)).rejects.toBeInstanceOf(OidcDiscoveryError)
  })

  it("rejects a non-HTTPS jwks_uri", async () => {
    mockDiscoveryResponse({
      issuer: GOOGLE_OIDC_ISSUER,
      jwks_uri: "http://www.googleapis.com/oauth2/v3/certs",
    })
    await expect(resolveJwksUri(GOOGLE_OIDC_ISSUER)).rejects.toBeInstanceOf(OidcDiscoveryError)
  })

  it("rejects a jwks_uri host off the allowlist (lookalike domain)", async () => {
    mockDiscoveryResponse({
      issuer: GOOGLE_OIDC_ISSUER,
      jwks_uri: "https://keys.evil.googleapis.com.attacker.com/certs",
    })
    await expect(resolveJwksUri(GOOGLE_OIDC_ISSUER)).rejects.toBeInstanceOf(OidcDiscoveryError)
  })

  it("rejects a non-2xx discovery response", async () => {
    mockDiscoveryResponse({}, { ok: false, status: 503 })
    await expect(resolveJwksUri(GOOGLE_OIDC_ISSUER)).rejects.toBeInstanceOf(OidcDiscoveryError)
  })

  it("rejects a malformed discovery doc", async () => {
    mockDiscoveryResponse({ issuer: GOOGLE_OIDC_ISSUER })
    await expect(resolveJwksUri(GOOGLE_OIDC_ISSUER)).rejects.toBeInstanceOf(OidcDiscoveryError)
  })

  it("rejects an issuer with no configured allowlist", async () => {
    mockDiscoveryResponse({
      issuer: "https://login.microsoftonline.com",
      jwks_uri: "https://login.microsoftonline.com/keys",
    })
    await expect(resolveJwksUri("https://login.microsoftonline.com")).rejects.toBeInstanceOf(
      OidcDiscoveryError,
    )
  })
})
