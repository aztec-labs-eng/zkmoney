/**
 * The claim gate: a DKIM-signed reply from the payee's own domain, carrying a challenge that names
 * one claimer. Every case here signs real bytes with a real key, because the checks that matter are
 * the ones a hand-built fixture would quietly skip — canonicalisation, `h=` coverage, alignment.
 */
import { generateKeyPairSync, createSign } from "node:crypto"
import { afterEach, describe, expect, it, vi } from "vitest"

import { bodyHash } from "../src/mailcore/dkim.js"
import {
  buildReplyDraft,
  challengeInSubject,
  claimChallenge,
  claimSubject,
  verifyClaimReply,
  type ClaimLink,
} from "../src/pay/index.js"

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
const DER = publicKey.export({ type: "spki", format: "der" }).toString("base64")

const CLAIMER = "0x2f1a5c0e"
const LINK = {
  intentId: "intent-nordwind",
  payeeDomain: "nordwind.example",
  payeeLock: "0x29269dc3b68bd3509a4990c461065818195fd93d021980de0efee07afb30d8b0",
  replyTo: "billing@nordwind.example",
  claimableUntil: 1_800_000_000,
  url: "https://invoices.zk.money/claim/intent-nordwind#tok",
} as unknown as ClaimLink

/** Serves the generated key for any selector, so a test never reaches real DNS. */
function stubDns(record = `v=DKIM1; k=rsa; p=${DER}`) {
  vi.stubGlobal("fetch", async () => Response.json({ Answer: [{ data: `"${record}"` }] }))
}

const canonValue = (value: string) => value.replace(/\s+/g, " ").trim()

/** A signed reply. Every knob a case needs to break is an argument. */
function reply(
  over: Partial<{
    from: string
    subject: string
    d: string
    h: string[]
    body: string
    extraTags: string
  }> = {},
) {
  const from = over.from ?? "billing@nordwind.example"
  const subject = over.subject ?? `Re: Your invoice is ready ${claimSubject(CHALLENGE)}`
  const d = over.d ?? "nordwind.example"
  const h = over.h ?? ["from", "to", "subject"]
  const body = over.body ?? "Thanks.\r\n"

  const fields: Record<string, string> = { from, to: "ap@acme.test", subject }
  const sigTags =
    `${over.extraTags ?? ""}v=1; a=rsa-sha256; c=relaxed/simple; d=${d}; s=sel; h=${h.join(
      ":",
    )}; ` + `bh=${bodyHash(body, "simple")}; b=`
  const signed = [
    ...h.map((name) => `${name}:${canonValue(fields[name] ?? "")}`),
    `dkim-signature:${canonValue(sigTags)}`,
  ].join("\r\n")

  const b = createSign("RSA-SHA256")
    .update(Buffer.from(signed, "latin1"))
    .sign(privateKey, "base64")
  const headers = [
    `From: ${from}`,
    "To: ap@acme.test",
    `Subject: ${subject}`,
    `DKIM-Signature: ${sigTags}${b}`,
  ].join("\r\n")
  return new TextEncoder().encode(`${headers}\r\n\r\n${body}`)
}

const CHALLENGE = claimChallenge("intent-nordwind", CLAIMER)

afterEach(() => vi.unstubAllGlobals())

describe("the challenge", () => {
  it("names one claimer at one intent", () => {
    expect(claimChallenge("i1", CLAIMER)).not.toBe(claimChallenge("i2", CLAIMER))
    expect(claimChallenge("i1", CLAIMER)).not.toBe(claimChallenge("i1", "0xsomeone-else"))
    expect(claimChallenge("i1", CLAIMER)).toBe(claimChallenge("i1", CLAIMER))
  })

  it("survives a Subject a mail client has decorated", () => {
    expect(challengeInSubject(`Re: Fwd: your invoice ${claimSubject(CHALLENGE)} (sent)`)).toBe(
      CHALLENGE,
    )
  })

  it("is not found in a truncated or padded one", () => {
    expect(challengeInSubject(`zk.money claim ${CHALLENGE.slice(0, 40)}`)).toBeNull()
    expect(challengeInSubject(`zk.money claim ${CHALLENGE}xyz`)).toBeNull()
    expect(challengeInSubject("zk.money claim")).toBeNull()
  })
})

describe("verifying the reply", () => {
  it("authorises the claimer the subject names", async () => {
    stubDns()
    const auth = await verifyClaimReply({ raw: reply(), link: LINK, claimer: CLAIMER })

    expect(auth).toEqual({
      intentId: "intent-nordwind",
      claimer: CLAIMER,
      payeeLock: LINK.payeeLock,
      signingDomain: "nordwind.example",
      selector: "sel",
      challenge: CHALLENGE,
      payout: null,
    })
  })

  it("refuses a reply signed by a domain that is not the payee's", async () => {
    stubDns()
    expect(
      await verifyClaimReply({ raw: reply({ d: "evil.test" }), link: LINK, claimer: CLAIMER }),
    ).toBe("signing domain is not the payee's")
  })

  // The whole point of putting the challenge in a header: unsigned, a relay rewrites it.
  it("refuses a reply whose Subject is outside the signature", async () => {
    stubDns()
    expect(
      await verifyClaimReply({ raw: reply({ h: ["from", "to"] }), link: LINK, claimer: CLAIMER }),
    ).toBe("subject is not signed")
  })

  it("refuses a challenge minted for someone else", async () => {
    stubDns()
    expect(await verifyClaimReply({ raw: reply(), link: LINK, claimer: "0xdeadbeef" })).toBe(
      "challenge is for another claimer",
    )
  })

  it("refuses a reply carrying no challenge at all", async () => {
    stubDns()
    expect(
      await verifyClaimReply({
        raw: reply({ subject: "Re: your invoice" }),
        link: LINK,
        claimer: CLAIMER,
      }),
    ).toBe("no challenge in the subject")
  })

  it("refuses a reply whose signature does not verify", async () => {
    const other = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey
    stubDns(`v=DKIM1; k=rsa; p=${other.export({ type: "spki", format: "der" }).toString("base64")}`)
    expect(await verifyClaimReply({ raw: reply(), link: LINK, claimer: CLAIMER })).toBe(
      "dkim did not verify",
    )
  })

  it("refuses an unsigned reply", async () => {
    stubDns()
    const raw = new TextEncoder().encode(
      "From: billing@nordwind.example\r\nSubject: hi\r\n\r\nbody\r\n",
    )
    expect(await verifyClaimReply({ raw, link: LINK, claimer: CLAIMER })).toBe("no dkim signature")
  })
})

describe("the reply the payer sends", () => {
  it("goes to the invoice's own From address, in its own thread", () => {
    const draft = buildReplyDraft(LINK, "Your invoice is ready")

    expect(draft.to).toBe("billing@nordwind.example")
    expect(draft.subject).toBe("Re: Your invoice is ready")
    expect(draft.body).toContain(LINK.url)
  })

  it("does not stack Re: on a subject that already carries one", () => {
    expect(buildReplyDraft(LINK, "RE: invoice 42").subject).toBe("RE: invoice 42")
  })
})

const PAYOUT_BODY = [
  "Thanks. Please pay our bank:",
  "",
  "IBAN: DE89 3704 0044 0532 0130 00",
  "Account name: Nordwind GmbH",
  "Address: Hafenstrasse 12",
  "City: Hamburg",
  "Postal code: 20457",
  "Country: DEU",
  "",
].join("\r\n")

describe("tags a signer may space out", () => {
  // RFC 6376 3.2 allows folding whitespace around `=`. Reading `l = 500` as no `l=` would skip the
  // rejection that stops a body being appended to after it was signed.
  it("rejects a spaced l= the way it rejects a tight one", async () => {
    stubDns()
    for (const spacing of ["l=32", "l = 32", "l\t=\t32"]) {
      const raw = reply({ extraTags: `${spacing}; ` })
      expect(await verifyClaimReply({ raw, link: LINK, claimer: CLAIMER })).toBe(
        "dkim did not verify",
      )
    }
  })

  it("rejects a spaced expired x=", async () => {
    stubDns()
    const raw = reply({ extraTags: "x = 1000000000; " })
    expect(await verifyClaimReply({ raw, link: LINK, claimer: CLAIMER })).toBe(
      "dkim did not verify",
    )
  })
})

describe("payout details in the reply", () => {
  it("reads them out of the body the signature covers", async () => {
    stubDns()
    const auth = await verifyClaimReply({
      raw: reply({ body: PAYOUT_BODY }),
      link: LINK,
      claimer: CLAIMER,
    })

    expect(auth).toMatchObject({
      payout: {
        iban: { value: "DE89370400440532013000", country: "DE", countryAlpha3: "DEU" },
        accountName: "Nordwind GmbH",
        address: {
          streetLine1: "Hafenstrasse 12",
          city: "Hamburg",
          postalCode: "20457",
          country: "DEU",
        },
      },
    })
  })

  // The signature is the whole authorisation. Details a relay appended are not the payee's.
  it("does not survive an edit to the body", async () => {
    stubDns()
    const raw = reply({ body: PAYOUT_BODY })
    const tampered = new TextEncoder().encode(
      new TextDecoder()
        .decode(raw)
        .replace("DE89 3704 0044 0532 0130 00", "GB29 NWBK 6016 1331 9268 19"),
    )
    expect(await verifyClaimReply({ raw: tampered, link: LINK, claimer: CLAIMER })).toBe(
      "dkim did not verify",
    )
  })
})
