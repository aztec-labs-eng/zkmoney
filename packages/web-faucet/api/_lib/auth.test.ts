import { afterEach, describe, expect, it } from "vitest"
import {
  AuthError,
  assertFaucetAccess,
  emailDomain,
  isEmailAllowed,
  oauthCallbackUrl,
  parseAllowedDomains,
} from "./auth.js"

describe("parseAllowedDomains", () => {
  it("splits on whitespace and lowercases", () => {
    expect(parseAllowedDomains("zkpassport.id  Aztec-Labs.com \n obsidion.xyz")).toEqual([
      "zkpassport.id",
      "aztec-labs.com",
      "obsidion.xyz",
    ])
  })

  it("returns empty for unset or blank", () => {
    expect(parseAllowedDomains(undefined)).toEqual([])
    expect(parseAllowedDomains("   ")).toEqual([])
  })
})

describe("emailDomain", () => {
  it("takes the part after the last @", () => {
    expect(emailDomain("mike@zkpassport.id")).toBe("zkpassport.id")
    expect(emailDomain('"a@b"@zkpassport.id')).toBe("zkpassport.id")
  })

  it("rejects malformed emails", () => {
    expect(emailDomain("no-at-sign")).toBeNull()
    expect(emailDomain("@zkpassport.id")).toBeNull()
    expect(emailDomain("mike@")).toBeNull()
  })
})

describe("isEmailAllowed", () => {
  const domains = ["zkpassport.id", "aztec-labs.com"]

  it("matches exact domain case-insensitively", () => {
    expect(isEmailAllowed("mike@zkpassport.id", domains)).toBe(true)
    expect(isEmailAllowed("Mike@ZKPassport.ID", domains)).toBe(true)
  })

  it("rejects other domains and subdomains", () => {
    expect(isEmailAllowed("mike@evil.com", domains)).toBe(false)
    expect(isEmailAllowed("mike@sub.zkpassport.id", domains)).toBe(false)
    expect(isEmailAllowed("mike@zkpassport.id.evil.com", domains)).toBe(false)
  })

  it("rejects everything when the whitelist is empty", () => {
    expect(isEmailAllowed("mike@zkpassport.id", [])).toBe(false)
  })
})

describe("oauthCallbackUrl", () => {
  afterEach(() => {
    delete process.env.PUBLIC_BASE_URL
  })

  it("appends /auth/google/callback to PUBLIC_BASE_URL", () => {
    process.env.PUBLIC_BASE_URL = "https://faucet.zk.money/"
    expect(oauthCallbackUrl({ headers: {} })).toBe("https://faucet.zk.money/auth/google/callback")
  })

  it("derives the base from forwarded headers when PUBLIC_BASE_URL is unset", () => {
    expect(
      oauthCallbackUrl({
        headers: { "x-forwarded-proto": "https", "x-forwarded-host": "obsidion-faucet.vercel.app" },
      }),
    ).toBe("https://obsidion-faucet.vercel.app/auth/google/callback")
  })
})

describe("assertFaucetAccess", () => {
  const domains = ["zkpassport.id"]

  it("passes a verified, whitelisted email", () => {
    expect(() =>
      assertFaucetAccess({ email: "mike@zkpassport.id", emailVerified: true }, domains),
    ).not.toThrow()
  })

  it("rejects unverified emails with 403", () => {
    try {
      assertFaucetAccess({ email: "mike@zkpassport.id", emailVerified: false }, domains)
      expect.unreachable()
    } catch (err) {
      expect(err).toBeInstanceOf(AuthError)
      expect((err as AuthError).status).toBe(403)
    }
  })

  it("rejects non-whitelisted domains with 403", () => {
    try {
      assertFaucetAccess({ email: "mike@evil.com", emailVerified: true }, domains)
      expect.unreachable()
    } catch (err) {
      expect((err as AuthError).status).toBe(403)
    }
  })

  it("fails closed with 500 when no whitelist is configured", () => {
    try {
      assertFaucetAccess({ email: "mike@zkpassport.id", emailVerified: true }, [])
      expect.unreachable()
    } catch (err) {
      expect((err as AuthError).status).toBe(500)
    }
  })
})
