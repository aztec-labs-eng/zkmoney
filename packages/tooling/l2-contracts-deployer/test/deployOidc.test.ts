import { afterEach, describe, expect, it, vi } from "vitest"
import { loadDeploymentJwks } from "../src/deployOidc.js"

describe("deployment OIDC key discovery", () => {
  afterEach(() => vi.useRealTimers())

  it("retries an issuer connection timeout without refetching successful issuers", async () => {
    vi.useFakeTimers()
    const attempts = new Map<string, number>()
    const getPublicKeysByIssuer = vi.fn(async (issuer: string) => {
      const attempt = (attempts.get(issuer) ?? 0) + 1
      attempts.set(issuer, attempt)
      if (issuer === "https://appleid.apple.com" && attempt === 1) {
        throw new TypeError("fetch failed", { cause: { code: "UND_ERR_CONNECT_TIMEOUT" } })
      }
      return [{
        kid: "test-key",
        n: "unused",
        e: "AQAB",
        limbs: { public_key_limbs: [], public_key_redc_limbs: [] },
        jwk_id: "0x12" as const,
      }]
    })
    const result = loadDeploymentJwks({ getPublicKeysByIssuer }, [
      "https://accounts.google.com",
      "https://appleid.apple.com",
    ])
    const assertion = expect(result).resolves.toEqual({
      "https://accounts.google.com": [18n],
      "https://appleid.apple.com": [18n],
    })
    await vi.runAllTimersAsync()
    await assertion
    expect(attempts.get("https://accounts.google.com")).toBe(1)
    expect(attempts.get("https://appleid.apple.com")).toBe(2)
  })

  it("fails deployment after bounded attempts instead of seeding missing issuer keys", async () => {
    vi.useFakeTimers()
    const error = new TypeError("fetch failed")
    const getPublicKeysByIssuer = vi.fn().mockRejectedValue(error)
    const assertion = expect(
      loadDeploymentJwks({ getPublicKeysByIssuer }, ["https://appleid.apple.com"]),
    ).rejects.toBe(error)
    await vi.runAllTimersAsync()
    await assertion
    expect(getPublicKeysByIssuer).toHaveBeenCalledTimes(3)
  })
})
