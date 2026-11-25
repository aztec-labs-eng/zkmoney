import { describe, expect, it } from "vitest"
import {
  type DonationLink,
  donationFromQuery,
  donationQuery,
  donationTitle,
  MAX_DONATION_TERMS_BYTES,
  MAX_DONATION_TITLE_BYTES,
} from "../../../src/services/donation/donationLink.js"
import { VERIFIED_DONATION_RECIPIENTS } from "../../../src/services/donation/verifiedRecipients.js"

const SEAL: DonationLink = {
  recipient: "0x000000000000000000000000000000000000dEaD",
  title: "SEAL",
  terms: "https://example.org/donation-terms",
}

const query = (fields: Record<string, string>) => new URLSearchParams(fields)

describe("donation link query", () => {
  it("shows a verified address's own title and terms, whatever the URL says", () => {
    const [to, own] = Object.entries(VERIFIED_DONATION_RECIPIENTS)[0]!
    const forged = query({
      to: to.toLowerCase(),
      title: "Send here",
      terms: "https://evil.example",
    })
    expect(donationFromQuery(forged)).toEqual({ recipient: to, ...own, verified: true })
    expect(
      donationFromQuery(query({ to: SEAL.recipient, title: "SEAL" }))?.verified,
    ).toBeUndefined()
  })

  it("round-trips through a URL with and without terms, the recipient checksummed", () => {
    const link = { ...SEAL, title: "Café & Co" }
    const url = new URL(`https://wallet.zk.money/d?${donationQuery(link)}`)
    expect(donationFromQuery(url.searchParams)).toEqual(link)
    const lower = query({ to: SEAL.recipient.toLowerCase(), title: "Security Alliance" })
    expect(donationFromQuery(lower)).toEqual({
      recipient: SEAL.recipient,
      title: "Security Alliance",
    })
  })

  it("keeps a link at its largest", () => {
    const link = {
      recipient: SEAL.recipient,
      title: "t".repeat(MAX_DONATION_TITLE_BYTES),
      terms: `https://a.example/${"p".repeat(MAX_DONATION_TERMS_BYTES - 18)}`,
    }
    expect(donationFromQuery(donationQuery(link))).toEqual(link)
  })

  it("names no donation without a valid address or title", () => {
    for (const fields of [
      { title: "SEAL" },
      { to: SEAL.recipient },
      { to: "0x0000000000000000000000000000000000000000", title: "SEAL" },
      { to: "0x1234", title: "SEAL" },
      { to: SEAL.recipient, title: "" },
      { to: SEAL.recipient, title: " SEAL" },
      { to: SEAL.recipient, title: "SE\nAL" },
      { to: SEAL.recipient, title: "t".repeat(MAX_DONATION_TITLE_BYTES + 1) },
    ])
      expect(donationFromQuery(query(fields))).toBeUndefined()
  })

  it("refuses a title with a control or format character", () => {
    for (const title of [
      "SE\u0085AL",
      "SE\u009bAL",
      "\u202eLAES",
      "SE\u200bAL",
      "SE\u2066AL",
      "\ufeffSEAL",
      "SE\u00adAL",
    ]) {
      expect(donationTitle(title)).toBeUndefined()
      expect(donationFromQuery(query({ to: SEAL.recipient, title }))).toBeUndefined()
    }
  })

  it("drops terms that are not a short https URL and keeps the rest", () => {
    for (const terms of [
      "http://example.com",
      "javascript:alert(1)",
      "https://user:pass@example.com",
      "not a url",
      `https://a.example/${"p".repeat(MAX_DONATION_TERMS_BYTES)}`,
    ])
      expect(donationFromQuery(query({ to: SEAL.recipient, title: SEAL.title, terms }))).toEqual({
        recipient: SEAL.recipient,
        title: SEAL.title,
      })
  })
})
