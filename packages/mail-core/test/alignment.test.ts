import { describe, expect, it } from "vitest"
import { checkAlignment, extractFromDomain } from "../src/alignment"
import { binaryToBytes } from "../src/bytes"
import { parseMessage } from "../src/message"
import { organizationalDomain } from "../src/psl"

function headersOf(block: string) {
  return parseMessage(binaryToBytes(`${block}\r\n\r\nbody\r\n`)).headers
}

function fromDomain(fromHeader: string) {
  return extractFromDomain(headersOf(fromHeader))
}

describe("From domain extraction", () => {
  it("reads a bare address", () => {
    expect(fromDomain("From: ada@example.com")).toMatchObject({ ok: true, domain: "example.com" })
  })

  it("prefers the bracketed address over the display name", () => {
    expect(fromDomain('From: "Billing" <ada@example.com>')).toMatchObject({
      ok: true,
      domain: "example.com",
    })
  })

  it("is not fooled by an address-shaped display name", () => {
    expect(fromDomain('From: "billing@bank.com" <ada@evil.example>')).toMatchObject({
      ok: true,
      domain: "evil.example",
    })
  })

  it("ignores a comma inside a quoted display name", () => {
    expect(fromDomain('From: "Lovelace, Ada" <ada@example.com>')).toMatchObject({
      ok: true,
      domain: "example.com",
    })
  })

  it("ignores RFC 5322 comments", () => {
    expect(fromDomain("From: ada@example.com (Ada Lovelace)")).toMatchObject({
      ok: true,
      domain: "example.com",
    })
  })

  it("unfolds a folded From header", () => {
    expect(fromDomain("From: Ada\r\n <ada@example.com>")).toMatchObject({
      ok: true,
      domain: "example.com",
    })
  })

  it("lowercases and drops the root dot", () => {
    expect(fromDomain("From: <ada@Example.COM.>")).toMatchObject({
      ok: true,
      domain: "example.com",
    })
  })

  it("takes the domain after the last @ in a quoted local part", () => {
    expect(fromDomain('From: "a@b" <ada@example.com>')).toMatchObject({
      ok: true,
      domain: "example.com",
    })
  })

  it("refuses a second From header", () => {
    const result = extractFromDomain(headersOf("From: a@bank.com\r\nFrom: b@evil.example"))
    expect(result).toMatchObject({ ok: false })
  })

  it("refuses two addresses in one From header", () => {
    expect(fromDomain("From: a@bank.com, b@evil.example")).toMatchObject({ ok: false })
  })

  it("refuses two bracketed addresses without a comma", () => {
    expect(fromDomain("From: <a@bank.com> <b@evil.example>")).toMatchObject({ ok: false })
  })

  it("refuses a missing From header", () => {
    expect(extractFromDomain(headersOf("Subject: hi"))).toMatchObject({ ok: false })
  })

  it("refuses group syntax with no address", () => {
    expect(fromDomain("From: undisclosed-recipients:;")).toMatchObject({ ok: false })
  })

  it("refuses an address literal", () => {
    expect(fromDomain("From: ada@[192.0.2.1]")).toMatchObject({ ok: false })
  })
})

describe("organizational domain", () => {
  it("takes two labels under a flat TLD", () => {
    expect(organizationalDomain("mail.example.com")).toMatchObject({
      organizational: "example.com",
      ruleKnown: true,
    })
  })

  it("takes three labels under a two-label suffix", () => {
    expect(organizationalDomain("mail.example.co.uk")).toMatchObject({
      publicSuffix: "co.uk",
      organizational: "example.co.uk",
      ruleKnown: true,
    })
  })
})

describe("DMARC-style alignment", () => {
  it("calls an exact match strict, with no PSL involved", () => {
    expect(checkAlignment("example.com", "example.com")).toMatchObject({
      aligned: true,
      mode: "strict",
      approximated: false,
    })
  })

  it("aligns a signing subdomain with the From domain", () => {
    expect(checkAlignment("example.com", "mail.example.com")).toMatchObject({
      aligned: true,
      mode: "relaxed",
      approximated: false,
    })
  })

  it("aligns a From subdomain with a parent signing domain", () => {
    expect(checkAlignment("news.example.com", "example.com")).toMatchObject({
      aligned: true,
      mode: "relaxed",
    })
  })

  it("refuses an ESP signing domain", () => {
    expect(checkAlignment("example.com", "amazonses.com")).toMatchObject({
      aligned: false,
      mode: "none",
    })
    expect(checkAlignment("bank.example", "sendgrid.net").aligned).toBe(false)
  })

  it("keeps separate registrants under a two-label suffix apart", () => {
    expect(checkAlignment("bank.co.uk", "evil.co.uk").aligned).toBe(false)
    expect(checkAlignment("bank.co.mz", "evil.co.mz").aligned).toBe(false)
  })

  it("is case and trailing-dot insensitive", () => {
    expect(checkAlignment("Example.com.", "EXAMPLE.com")).toMatchObject({
      aligned: true,
      mode: "strict",
    })
  })
})
