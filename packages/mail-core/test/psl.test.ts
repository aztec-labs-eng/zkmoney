import { describe, expect, it } from "vitest"
import { checkAlignment } from "../src/alignment"
import { organizationalDomain } from "../src/psl"
import { PSL_COMMIT, PSL_VERSION } from "../src/pslData"

/**
 * The TLDs below were once asserted to have no second-level rules. Each of them does, and each
 * wrong answer collapsed two unrelated registrants into one organizational domain, which reads as
 * an aligned signature. They are pinned here individually so a future trim of the list cannot
 * quietly reintroduce one.
 */
const SECOND_LEVEL = [
  ["invoices.com.co", "com.co", "invoices.com.co"],
  ["invoices.co.me", "co.me", "invoices.co.me"],
  ["invoices.com.ai", "com.ai", "invoices.com.ai"],
  ["invoices.com.io", "com.io", "invoices.com.io"],
  ["invoices.com.pt", "com.pt", "invoices.com.pt"],
  ["invoices.co.at", "co.at", "invoices.co.at"],
  ["mail.acme.co.uk", "co.uk", "acme.co.uk"],
] as const

describe("public suffix rules", () => {
  it("carries a dated snapshot of the list", () => {
    expect(PSL_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}/)
    expect(PSL_COMMIT).toMatch(/^[0-9a-f]{40}$/)
  })

  it.each(SECOND_LEVEL)("reads %s as %s + one label", (domain, suffix, organizational) => {
    expect(organizationalDomain(domain)).toMatchObject({
      publicSuffix: suffix,
      organizational,
      ruleKnown: true,
      section: "icann",
    })
  })

  it("takes two labels under a genuinely flat TLD", () => {
    expect(organizationalDomain("mail.example.com")).toMatchObject({
      publicSuffix: "com",
      organizational: "example.com",
      ruleKnown: true,
    })
  })

  it("honours wildcard and exception rules", () => {
    expect(organizationalDomain("a.b.ck").publicSuffix).toBe("b.ck")
    expect(organizationalDomain("www.ck").publicSuffix).toBe("ck")
  })

  it("separates co-tenants of a private-section suffix", () => {
    expect(organizationalDomain("acme.github.io")).toMatchObject({
      publicSuffix: "github.io",
      organizational: "acme.github.io",
      section: "private",
    })
  })

  it("matches an IDN rule in its punycoded form", () => {
    expect(organizationalDomain("shop.xn--55qx5d.cn").publicSuffix).toBe("xn--55qx5d.cn")
  })

  it("reports the default rule as unknown", () => {
    expect(organizationalDomain("host.invalid-tld-that-does-not-exist")).toMatchObject({
      organizational: "host.invalid-tld-that-does-not-exist",
      ruleKnown: false,
      section: "default",
    })
  })
})

describe("alignment under a second-level suffix", () => {
  it("refuses two registrants that share only the suffix", () => {
    expect(checkAlignment("invoices.com.co", "attacker.com.co")).toMatchObject({
      aligned: false,
      mode: "none",
      fromOrganizational: "invoices.com.co",
      signingOrganizational: "attacker.com.co",
      approximated: false,
    })
  })

  it.each(["co.me", "com.ai", "com.io", "com.pt", "co.at", "co.uk"])(
    "refuses two registrants under %s",
    (suffix) => {
      expect(checkAlignment(`invoices.${suffix}`, `attacker.${suffix}`).aligned).toBe(false)
    },
  )

  it("still aligns a signing subdomain under such a suffix", () => {
    expect(checkAlignment("acme.co.uk", "mail.acme.co.uk")).toMatchObject({
      aligned: true,
      mode: "relaxed",
      approximated: false,
    })
  })

  it("marks alignment under an unknown suffix as approximated", () => {
    expect(checkAlignment("bank.invalid-tld", "evil.invalid-tld")).toMatchObject({
      aligned: false,
    })
    expect(checkAlignment("mail.bank.invalid-tld", "bank.invalid-tld")).toMatchObject({
      aligned: true,
      mode: "relaxed",
      approximated: true,
    })
  })
})
