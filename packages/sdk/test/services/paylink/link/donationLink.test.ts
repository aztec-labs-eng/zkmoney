import { describe, expect, it } from "vitest"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import {
  decodeDonationLocatorPayload,
  type DonationLink,
  donationTitle,
  encodeDonationLocatorPayload,
  MAX_DONATION_TERMS_BYTES,
  MAX_DONATION_TITLE_BYTES,
  resolveShortDonation,
} from "../../../../src/services/paylink/link/donationLink.js"
import {
  decodeLinkFragment,
  encodeLinkFragment,
  type LinkKey,
  LinkKind,
  linkSecret,
  linkTag,
  MAX_LINK_PAYLOAD_BYTES,
  randomLinkKey,
  sealLinkPayload,
} from "../../../../src/services/paylink/link/linkLocator.js"

const SEAL: DonationLink = {
  recipient: "0x12f61AB980C463C3eCf53fAD0611eA385d15B866",
  title: "SEAL",
  terms:
    "https://initiatives.thedao.fund/initiative/seal-intel-scaling-blockchain-threat-intelligence-enhancing",
}

/** The payload with its terms replaced by `terms`, bypassing the encoder's check. */
function withRawTerms(link: DonationLink, terms: string): Uint8Array {
  const base = encodeDonationLocatorPayload({ recipient: link.recipient, title: link.title })
  const raw = new TextEncoder().encode(terms)
  const out = new Uint8Array(base.length + raw.length)
  out.set(base)
  new DataView(out.buffer).setUint16(base.length - 2, raw.length)
  out.set(raw, base.length)
  return out
}

describe("donation link payload", () => {
  it("round-trips with and without terms", () => {
    expect(decodeDonationLocatorPayload(encodeDonationLocatorPayload(SEAL))).toEqual(SEAL)
    const bare = { recipient: SEAL.recipient, title: "Security Alliance" }
    expect(decodeDonationLocatorPayload(encodeDonationLocatorPayload(bare))).toEqual(bare)
  })

  it("checksums the recipient", () => {
    const lower = { ...SEAL, recipient: SEAL.recipient.toLowerCase() as `0x${string}` }
    expect(decodeDonationLocatorPayload(encodeDonationLocatorPayload(lower)).recipient).toBe(
      SEAL.recipient,
    )
  })

  it("seals at its largest", () => {
    const link = {
      recipient: SEAL.recipient,
      title: "t".repeat(MAX_DONATION_TITLE_BYTES),
      terms: `https://a.example/${"p".repeat(MAX_DONATION_TERMS_BYTES - 18)}`,
    }
    const bytes = encodeDonationLocatorPayload(link)
    expect(bytes.length).toBe(MAX_LINK_PAYLOAD_BYTES)
    expect(() => sealLinkPayload(LinkKind.Donation, randomLinkKey(), bytes)).not.toThrow()
    expect(decodeDonationLocatorPayload(bytes)).toEqual(link)
  })

  it("refuses a link it cannot carry", () => {
    const bad: DonationLink[] = [
      { ...SEAL, recipient: "0x0000000000000000000000000000000000000000" },
      { ...SEAL, recipient: "0x1234" },
      { ...SEAL, title: "" },
      { ...SEAL, title: " SEAL" },
      { ...SEAL, title: "SE\nAL" },
      { ...SEAL, title: "t".repeat(MAX_DONATION_TITLE_BYTES + 1) },
      { ...SEAL, terms: "http://example.com" },
      { ...SEAL, terms: "javascript:alert(1)" },
      { ...SEAL, terms: "https://user:pass@example.com" },
      { ...SEAL, terms: `https://a.example/${"p".repeat(MAX_DONATION_TERMS_BYTES)}` },
    ]
    for (const link of bad) expect(() => encodeDonationLocatorPayload(link)).toThrow()
  })

  it("refuses a title with a control or format character, to encode and to decode", () => {
    const utf8 = new TextEncoder()
    const recipient = encodeDonationLocatorPayload({
      recipient: SEAL.recipient,
      title: "x",
    }).subarray(1, 21)
    /** The payload with `title` as is, bypassing the encoder's check. */
    const withRawTitle = (title: string) => {
      const raw = utf8.encode(title)
      return Uint8Array.from([1, ...recipient, raw.length, ...raw, 0, 0])
    }
    expect(decodeDonationLocatorPayload(withRawTitle("SEAL"))).toEqual({
      recipient: SEAL.recipient,
      title: "SEAL",
    })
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
      expect(() => encodeDonationLocatorPayload({ ...SEAL, title })).toThrow()
      expect(() => decodeDonationLocatorPayload(withRawTitle(title))).toThrow()
    }
  })

  it("drops terms that are not a short https URL and keeps the rest", () => {
    for (const terms of [
      "http://example.com",
      "javascript:alert(1)",
      "not a url",
      `https://a.example/${"p".repeat(MAX_DONATION_TERMS_BYTES)}`,
    ]) {
      expect(decodeDonationLocatorPayload(withRawTerms(SEAL, terms))).toEqual({
        recipient: SEAL.recipient,
        title: SEAL.title,
      })
    }
  })

  it("refuses a malformed payload", () => {
    const good = encodeDonationLocatorPayload(SEAL)
    const format = Uint8Array.from(good)
    format[0] = 2
    const title = Uint8Array.from(good)
    title[21] = 200
    for (const bytes of [
      new Uint8Array(0),
      format,
      title,
      good.subarray(0, good.length - 1),
      Uint8Array.from([...good, 0]),
    ])
      expect(() => decodeDonationLocatorPayload(bytes)).toThrow()
  })
})

describe("donation link fragments", () => {
  it("round-trip the donation kind", () => {
    const seed = Uint8Array.from({ length: 16 }, (_, i) => i)
    expect(decodeLinkFragment(encodeLinkFragment(LinkKind.Donation, seed))).toEqual({
      kind: LinkKind.Donation,
      seed,
    })
  })
})

/** A node holding each payload under the link's donation tag, sealed by `signer` (the link's key by default). */
async function nodeWith(
  key: LinkKey,
  logs: { payload: Uint8Array; signer?: LinkKey; kind?: LinkKind }[],
): Promise<Pick<AztecNode, "getPrivateLogsByTags">> {
  const tag = await linkTag(await linkSecret(LinkKind.Donation, key.seed))
  const sealed = logs.map(({ payload, signer, kind }, i) => ({
    logData: [tag, ...sealLinkPayload(kind ?? LinkKind.Donation, signer ?? key, payload)],
    txHash: { toString: () => `0x${i}` },
    blockNumber: i + 1,
    nullifiers: [],
  }))
  return { getPrivateLogsByTags: async () => [sealed] } as never
}

describe("resolveShortDonation", () => {
  it("returns the first payload the link's key signed that decodes", async () => {
    const key = randomLinkKey()
    const later = { ...SEAL, title: "Later" }
    const node = await nodeWith(key, [
      {
        payload: encodeDonationLocatorPayload({ ...SEAL, title: "Forged" }),
        signer: randomLinkKey(),
      },
      { payload: new Uint8Array([9, 9, 9]) },
      { payload: encodeDonationLocatorPayload(SEAL) },
      { payload: encodeDonationLocatorPayload(later) },
    ])
    expect(await resolveShortDonation({ node }, key.seed)).toEqual(SEAL)
  })

  it("finds nothing sealed for another kind", async () => {
    const key = randomLinkKey()
    const node = await nodeWith(key, [
      { payload: encodeDonationLocatorPayload(SEAL), kind: LinkKind.Request },
    ])
    expect(await resolveShortDonation({ node }, key.seed)).toBeUndefined()
  })
})
