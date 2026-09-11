/**
 * The payee's claim link, against the invoice this lane exists to pay: nordwind.example, DKIM pass with
 * `d=` aligned to the From domain, USD 312.40 parsed and NOT proven.
 *
 * The property under test throughout: only an address at the verified payee domain can be locked
 * to, and the description a payee is shown cannot disagree with the escrow they are handed.
 */

import { describe, expect, it } from "vitest"

import type { DkimVerdict, ScannedInvoice } from "../src/mailCore.js"
import {
  buildClaimLink,
  buildCommitment,
  payeeField,
  toFieldHex,
  claimStatus,
  claimTokenMatches,
  claimView,
  ClaimRecordIntegrityError,
  newClaimToken,
  parsedAmount,
  provenAmount,
  requireAlignedInvoice,
  type ClaimLinkInput,
  type ClaimRecord,
  type TokenRef,
} from "../src/pay/index.js"

const ALIGNED_PASS: DkimVerdict = {
  status: "pass",
  signingDomain: "nordwind.example",
  selector: "s1",
  aligned: true,
  repair: { attempted: true, applied: null },
}

const USDC: TokenRef = { address: "0xusdc", symbol: "USDC", decimals: 6 }

const CLAIM_ORIGIN = "https://invoices.zk.money"
const PAYLINK_URL = "https://paylink.zk.money/claim#Zm9vYmFy"
const WALLET_ORIGIN = "https://paylink.zk.money"
const FROM = 1_754_649_840
const UNTIL = 1_757_241_840

function nordwind(over: Partial<ScannedInvoice> = {}): ScannedInvoice {
  return {
    gmailMessageId: "msg-nordwind-0142",
    gmailThreadId: "thread-nordwind",
    receivedAt: new Date("2026-02-14T10:04:00.000Z"),
    subject: "Invoice NW-2026-0142",
    fromAddress: "Nordwind <billing@nordwind.example>",
    dkim: ALIGNED_PASS,
    extraction: {
      payeeDomain: "nordwind.example",
      amount: { value: "312.40", currency: "USD", margin: 3.1, candidates: 5 },
      reference: "NW-2026-0142",
      dueDate: null,
      payout: null,
    },
    ...over,
  }
}

const PARSED = parsedAmount(nordwind().extraction.amount!)
const SALT = "0x0000000000000000000000000000000000000000000000000000000000000007" as const
const COMMITMENT = buildCommitment(requireAlignedInvoice(nordwind()), PARSED, SALT)

function linkInput(over: Partial<ClaimLinkInput> = {}): ClaimLinkInput {
  return {
    intentId: "intent-nordwind",
    invoice: requireAlignedInvoice(nordwind()),
    commitment: COMMITMENT,
    escrowAddress: "0xescrow",
    partialAddress: "0xpartial",
    secret: "0x0000000000000000000000000000000000000000000000000000000000000009",
    token: USDC,
    amount: "312400000",
    claimableFrom: FROM,
    claimableUntil: UNTIL,
    paylinkUrl: PAYLINK_URL,
    claimOrigin: CLAIM_ORIGIN,
    walletOrigin: WALLET_ORIGIN,
    ...over,
  }
}

const record = (over: Partial<ClaimLinkInput> = {}): ClaimRecord => ({
  link: buildClaimLink(linkInput(over)),
  commitment: over.commitment ?? COMMITMENT,
})

describe("who the escrow locks to", () => {
  it("takes the address from the verified From header", () => {
    const link = buildClaimLink(linkInput())

    expect(link.replyTo).toBe("billing@nordwind.example")
    expect(link.payeeLock).toBe(COMMITMENT.payee)
    expect(link.commitment).toBe(COMMITMENT.commitment)
  })

  // The escrow locks to the domain, not the mailbox: whoever sent the invoice may have left
  // before it is paid, and the DKIM key belongs to the domain either way.
  it("locks to the payee domain the commitment already hashed", () => {
    const link = buildClaimLink(linkInput())
    expect(link.payeeLock).toBe(toFieldHex(payeeField("nordwind.example")))
    expect(link.payeeDomain).toBe("nordwind.example")
  })

  it("refuses a From address outside the verified payee domain", () => {
    const spoofed = nordwind({ fromAddress: "billing@nordwind.example.evil.example" })
    expect(() => buildClaimLink(linkInput({ invoice: requireAlignedInvoice(spoofed) }))).toThrow(
      TypeError,
    )
  })

  it("refuses an invoice with no usable From address", () => {
    expect(() =>
      buildClaimLink(
        linkInput({ invoice: requireAlignedInvoice(nordwind({ fromAddress: null })) }),
      ),
    ).toThrow(TypeError)
  })
})

describe("the record cannot lie about itself", () => {
  it("refuses a commitment that does not reopen to its own preimage", () => {
    const edited = {
      ...COMMITMENT,
      preimage: {
        ...COMMITMENT.preimage,
        amount: parsedAmount({ ...nordwind().extraction.amount!, value: "28.78" }),
      },
    }
    expect(() => buildClaimLink(linkInput({ commitment: edited }))).toThrow(/does not match/)
  })

  it("refuses a commitment naming a payee the invoice does not", () => {
    const stripe = nordwind({
      fromAddress: "billing@stripe.com",
      extraction: { ...nordwind().extraction, payeeDomain: "stripe.com" },
    })
    const elsewhere = buildCommitment(requireAlignedInvoice(stripe), PARSED, SALT)

    expect(() => buildClaimLink(linkInput({ commitment: elsewhere }))).toThrow(/stripe\.com/)
  })

  it("refuses an empty claim window", () => {
    expect(() => buildClaimLink(linkInput({ claimableUntil: FROM }))).toThrow(RangeError)
  })

  it("refuses an amount that is not whole base units", () => {
    expect(() => buildClaimLink(linkInput({ amount: "312.40" }))).toThrow(TypeError)
  })
})

describe("the two links", () => {
  it("puts the capability in the fragment of the link the payee receives", () => {
    const link = buildClaimLink(linkInput())

    expect(link.url).toBe(`${CLAIM_ORIGIN}/claim/intent-nordwind#${link.claimToken}`)
    // Everything before the # is what a server, a proxy or a Referer would ever see.
    expect(link.url.split("#")[0]).not.toContain(link.claimToken)
  })

  it("carries the wallet's own link verbatim", () => {
    expect(buildClaimLink(linkInput()).walletUrl).toBe(PAYLINK_URL)
  })

  it("mints a fresh capability per link, and honours a supplied one", () => {
    const a = buildClaimLink(linkInput())
    const b = buildClaimLink(linkInput())
    expect(a.claimToken).not.toBe(b.claimToken)

    const pinned = newClaimToken()
    expect(buildClaimLink(linkInput({ claimToken: pinned })).claimToken).toBe(pinned)
  })

  // The wallet url is a navigation target handed to the payee's browser: an unchecked string here
  // is an open redirect off the claim page.
  it.each([
    ["a path that is not the shipped one", "https://paylink.zk.money/x#abc"],
    ["no fragment, so no escrow", "https://paylink.zk.money/claim"],
    ["a query", "https://paylink.zk.money/claim?a=1#abc"],
    ["plain http", "http://paylink.zk.money/claim#abc"],
    ["not a url at all", "javascript:alert(1)"],
  ])("refuses a paylink url with %s", (_why, paylinkUrl) => {
    expect(() => buildClaimLink(linkInput({ paylinkUrl }))).toThrow(TypeError)
  })

  it("refuses a claim origin that is not https", () => {
    expect(() => buildClaimLink(linkInput({ claimOrigin: "http://invoices.example" }))).toThrow(
      TypeError,
    )
  })

  it("allows a local claim origin over http, for a dev run", () => {
    const link = buildClaimLink(linkInput({ claimOrigin: "http://localhost:8065" }))
    expect(link.url.startsWith("http://localhost:8065/claim/")).toBe(true)
  })
})

describe("the capability comparison", () => {
  it("matches only the exact token", () => {
    const token = newClaimToken()
    expect(claimTokenMatches(token, token)).toBe(true)
    expect(claimTokenMatches(newClaimToken(), token)).toBe(false)
  })

  it("is false, not a throw, for anything the wrong shape", () => {
    const token = newClaimToken()
    expect(claimTokenMatches("", token)).toBe(false)
    expect(claimTokenMatches(`${token}0`, token)).toBe(false)
    expect(claimTokenMatches(undefined as unknown as string, token)).toBe(false)
  })
})

describe("what the page renders", () => {
  it("names the payee domain, the reference and the escrowed balance", () => {
    const view = claimView(record(), FROM + 60)

    expect(view.payeeDomain).toBe("nordwind.example")
    expect(view.replyTo).toBe("billing@nordwind.example")
    expect(view.reference).toBe("NW-2026-0142")
    expect(view.escrow).toMatchObject({ amount: "312400000", display: "312.4", symbol: "USDC" })
    expect(view.status).toBe("claimable")
    expect(view.walletUrl).toBe(PAYLINK_URL)
  })

  // The whole point of the evidence tier: a figure the classifier read must never reach a screen
  // looking like one a proof binds.
  it("carries the evidence tier with the figure, never a bare amount", () => {
    const view = claimView(record(), FROM + 60)
    expect(view.amount).toEqual({ evidence: "parsed", value: "312.40", currency: "USD" })
    expect(Object.keys(view)).not.toContain("value")

    const proven = buildCommitment(
      requireAlignedInvoice(nordwind()),
      provenAmount({ value: "312.40", currency: "USD", proofReference: "proof-1" }),
      SALT,
    )
    const provenView = claimView(record({ commitment: proven }), FROM + 60)

    expect(provenView.amount.evidence).toBe("proven")
    expect(provenView.commitment).not.toBe(view.commitment)
  })

  it("withholds the wallet link outside the claim window", () => {
    expect(claimStatus(buildClaimLink(linkInput()), FROM - 1)).toBe("early")
    expect(claimView(record(), FROM - 1).walletUrl).toBeNull()
    expect(claimView(record(), UNTIL).status).toBe("expired")
    expect(claimView(record(), UNTIL).walletUrl).toBeNull()
  })

  it("serves nothing for a record edited under the hash", () => {
    const good = record()
    const tampered: ClaimRecord = {
      link: good.link,
      commitment: {
        ...good.commitment,
        preimage: { ...good.commitment.preimage, payeeDomain: "evil.example" },
      },
    }
    expect(() => claimView(tampered, FROM + 60)).toThrow(ClaimRecordIntegrityError)
  })

  it("serves nothing when the link and the commitment name different invoices", () => {
    const good = record()
    const other = buildCommitment(
      requireAlignedInvoice(
        nordwind({ extraction: { ...nordwind().extraction, reference: "other" } }),
      ),
      PARSED,
      SALT,
    )
    expect(() => claimView({ link: good.link, commitment: other }, FROM + 60)).toThrow(
      ClaimRecordIntegrityError,
    )
  })
})
