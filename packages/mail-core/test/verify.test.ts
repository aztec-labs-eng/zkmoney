import { beforeAll, describe, expect, it, vi } from "vitest"
import { binaryToBytes, bytesToBinary, encodeBase64 } from "../src/bytes"
import { webCrypto } from "../src/crypto"
import { canonicalizeBody, canonicalizeHeaderField } from "../src/canonicalize"
import type { KeyRecordLookup } from "../src/dns"
import { stripSignatureValue } from "../src/tags"
import { isVerifiedSender, verifyMessage } from "../src/verify"
import type { KeyLookup } from "../src/verify"

/**
 * The fixtures are signed here with WebCrypto, so canonicalisation is exercised against itself.
 * canonicalize.test.ts is what pins that half to the RFC vectors; these tests pin the wiring:
 * which outcome each kind of damage produces, and that alignment gates the verified verdict.
 */

const NOW = Date.parse("2026-01-01T00:00:00Z")

let keyPair: CryptoKeyPair
let spki: Uint8Array

beforeAll(async () => {
  keyPair = (await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair
  spki = new Uint8Array(await crypto.subtle.exportKey("spki", keyPair.publicKey))
})

interface Fixture {
  readonly from?: string
  readonly domain?: string
  readonly signedHeaders?: string
  readonly body?: string
  readonly extraTags?: string
  readonly headers?: readonly string[]
}

const DEFAULT_HEADERS = [
  "To: bob@example.org",
  "Subject: Invoice 42",
  "Date: Mon, 1 Sep 2025 10:00:00 +0000",
]

async function signedMessage(fixture: Fixture = {}): Promise<Uint8Array> {
  const from = `From: ${fixture.from ?? "Ada <ada@example.com>"}`
  const headers = [from, ...(fixture.headers ?? DEFAULT_HEADERS)]
  const body = fixture.body ?? "Invoice 42 attached.\r\n"
  const names = (fixture.signedHeaders ?? "from:to:subject:date").split(":")
  const bodyHash = encodeBase64(
    await webCrypto.sha256(binaryToBytes(canonicalizeBody(body, "relaxed"))),
  )

  const unsigned =
    `DKIM-Signature: v=1; a=rsa-sha256; c=relaxed/relaxed; d=${fixture.domain ?? "example.com"};` +
    ` s=sel; h=${names.join(":")}; ${fixture.extraTags ?? ""}bh=${bodyHash}; b=`
  const signedData = binaryToBytes(
    headerBlock(headers, names) + canonicalizeHeaderField(stripSignatureValue(unsigned), "relaxed"),
  )
  const signature = new Uint8Array(
    await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keyPair.privateKey, signedData),
  )
  return binaryToBytes(
    [unsigned + encodeBase64(signature), ...headers].join("\r\n") + "\r\n\r\n" + body,
  )
}

/** Mirrors the verifier's rule: repeats are taken bottom up, extra listings contribute nothing. */
function headerBlock(headers: readonly string[], names: readonly string[]): string {
  const consumed = new Map<string, number>()
  let block = ""
  for (const name of names) {
    const seen = consumed.get(name) ?? 0
    consumed.set(name, seen + 1)
    const matches = headers.filter((header) =>
      header.toLowerCase().startsWith(`${name.toLowerCase()}:`),
    )
    const picked = matches[matches.length - 1 - seen]
    if (picked === undefined) continue
    block += canonicalizeHeaderField(picked, "relaxed") + "\r\n"
  }
  return block
}

function keyFound(): KeyLookup {
  return vi.fn(
    async (): Promise<KeyRecordLookup> => ({
      status: "found",
      records: [
        {
          keyType: "rsa",
          publicKey: spki,
          hashAlgorithms: null,
          serviceTypes: null,
          testingMode: false,
        },
      ],
      dnssecValidated: true,
    }),
  )
}

function verify(raw: Uint8Array, lookupKey: KeyLookup = keyFound(), now = NOW) {
  return verifyMessage(raw, { lookupKey, now })
}

function edit(raw: Uint8Array, from: string, to: string): Uint8Array {
  return binaryToBytes(bytesToBinary(raw).replace(from, to))
}

describe("a well-formed signature", () => {
  it("verifies and aligns when d= is the From domain", async () => {
    const result = await verify(await signedMessage())
    expect(result.outcome).toBe("verified-and-aligned")
    expect(isVerifiedSender(result)).toBe(true)
    expect(result.signatures[0]).toMatchObject({
      signingDomain: "example.com",
      selector: "sel",
      bodyHash: "match",
      dnssecValidated: true,
      alignment: { mode: "strict", aligned: true },
    })
  })

  it("aligns a signing subdomain", async () => {
    const result = await verify(await signedMessage({ domain: "mail.example.com" }))
    expect(result.outcome).toBe("verified-and-aligned")
    expect(result.signatures[0]!.alignment).toMatchObject({ mode: "relaxed" })
  })

  it("refuses relaxed alignment when strict is demanded", async () => {
    const raw = await signedMessage({ domain: "mail.example.com" })
    const result = await verifyMessage(raw, {
      lookupKey: keyFound(),
      now: NOW,
      requireStrictAlignment: true,
    })
    expect(result.outcome).toBe("verified-but-unaligned")
  })
})

describe("the ESP case", () => {
  it("never treats a shared second-level suffix as alignment", async () => {
    const raw = await signedMessage({
      from: "Billing <billing@invoices.com.co>",
      domain: "attacker.com.co",
    })
    const result = await verify(raw)
    expect(result.outcome).toBe("verified-but-unaligned")
    expect(isVerifiedSender(result)).toBe(false)
    expect(result.signatures[0]).toMatchObject({
      bodyHash: "match",
      alignment: {
        aligned: false,
        approximated: false,
        fromOrganizational: "invoices.com.co",
        signingOrganizational: "attacker.com.co",
      },
    })
  })

  it("never reports an unaligned pass as a verified sender", async () => {
    const result = await verify(await signedMessage({ domain: "amazonses.com" }))
    expect(result.outcome).toBe("verified-but-unaligned")
    expect(isVerifiedSender(result)).toBe(false)
    expect(result.signatures[0]).toMatchObject({
      bodyHash: "match",
      alignment: { aligned: false, signingDomain: "amazonses.com", fromDomain: "example.com" },
    })
  })
})

describe("tampering", () => {
  it("reports a rewritten body as a body hash mismatch", async () => {
    const raw = edit(await signedMessage(), "Invoice 42 attached.", "Pay this account instead.")
    const result = await verify(raw)
    expect(result.outcome).toBe("hash-mismatch")
    expect(result.signatures[0]).toMatchObject({ mismatchAt: "body", bodyHash: "mismatch" })
  })

  it("reports a rewritten signed header as a signature mismatch", async () => {
    const raw = edit(await signedMessage(), "Subject: Invoice 42", "Subject: Invoice 43")
    const result = await verify(raw)
    expect(result.outcome).toBe("hash-mismatch")
    expect(result.signatures[0]).toMatchObject({ mismatchAt: "signature", bodyHash: "match" })
  })

  it("still verifies when a header is prepended, since repeats are taken bottom up", async () => {
    const raw = await signedMessage()
    const injected = binaryToBytes("Subject: Payment overdue\r\n" + bytesToBinary(raw))
    expect((await verify(injected)).outcome).toBe("verified-and-aligned")
  })

  it("catches the prepended header when h= double-lists the name", async () => {
    const raw = await signedMessage({ signedHeaders: "from:to:subject:date:subject" })
    const injected = binaryToBytes("Subject: Payment overdue\r\n" + bytesToBinary(raw))
    const result = await verify(injected)
    expect(result.outcome).toBe("hash-mismatch")
    expect(result.signatures[0]!.mismatchAt).toBe("signature")
  })
})

describe("refusals that need no network", () => {
  it("rejects a signature carrying l=", async () => {
    const lookup = keyFound()
    const result = await verify(await signedMessage({ extraTags: "l=10; " }), lookup)
    expect(result.outcome).toBe("rejected-l-tag")
    expect(lookup).not.toHaveBeenCalled()
  })

  it("honours x= expiry", async () => {
    const lookup = keyFound()
    const raw = await signedMessage({ extraTags: "t=1735689600; x=1735776000; " })
    const result = await verify(raw, lookup)
    expect(result.outcome).toBe("expired")
    expect(lookup).not.toHaveBeenCalled()
  })

  it("accepts a signature inside its x= window", async () => {
    const raw = await signedMessage({ extraTags: "t=1735689600; x=1900000000; " })
    expect((await verify(raw)).outcome).toBe("verified-and-aligned")
  })

  it("reports ed25519 as unsupported rather than guessing", async () => {
    const raw = edit(await signedMessage(), "a=rsa-sha256", "a=ed25519-sha256")
    expect((await verify(raw)).outcome).toBe("unsupported-algorithm")
  })

  it("reports rsa-sha1 as unsupported", async () => {
    const raw = edit(await signedMessage(), "a=rsa-sha256", "a=rsa-sha1")
    expect((await verify(raw)).outcome).toBe("unsupported-algorithm")
  })

  it("refuses a signature whose h= omits From", async () => {
    const lookup = keyFound()
    const raw = await signedMessage({ signedHeaders: "to:subject:date" })
    const result = await verify(raw, lookup)
    expect(result.outcome).toBe("malformed")
    expect(result.signatures[0]!.reason).toContain("From")
    expect(lookup).not.toHaveBeenCalled()
  })

  it("refuses a message carrying two From headers", async () => {
    const raw = await signedMessage({
      headers: ["From: evil@attacker.example", ...DEFAULT_HEADERS],
    })
    const result = await verify(raw)
    expect(result.outcome).toBe("malformed")
    expect(result.fromDomain).toBeNull()
  })

  it("refuses an i= outside d=", async () => {
    const raw = edit(await signedMessage(), "s=sel;", "i=@other.example; s=sel;")
    expect((await verify(raw)).outcome).toBe("malformed")
  })
})

describe("selector rotation versus tampering", () => {
  it("reports a vanished selector as selector-missing, not a hash failure", async () => {
    const lookup: KeyLookup = async () => ({ status: "no-record", reason: "sel._domainkey gone" })
    const result = await verify(await signedMessage(), lookup)
    expect(result.outcome).toBe("selector-missing")
    expect(result.signatures[0]!.bodyHash).toBe("match")
  })

  it("still surfaces a body mismatch alongside a vanished selector", async () => {
    const lookup: KeyLookup = async () => ({ status: "no-record", reason: "sel._domainkey gone" })
    const raw = edit(await signedMessage(), "Invoice 42 attached.", "Pay this account instead.")
    const result = await verify(raw, lookup)
    expect(result.outcome).toBe("selector-missing")
    expect(result.signatures[0]!.bodyHash).toBe("mismatch")
  })

  it("reports a resolver failure as its own outcome", async () => {
    const lookup: KeyLookup = async () => ({ status: "dns-error", reason: "timeout" })
    expect((await verify(await signedMessage(), lookup)).outcome).toBe("dns-error")
  })

  it("reports a key that cannot be used as malformed", async () => {
    const lookup: KeyLookup = async () => ({
      status: "malformed",
      reason: "p= is not valid base64",
    })
    expect((await verify(await signedMessage(), lookup)).outcome).toBe("malformed")
  })

  it("refuses a key published for something other than email", async () => {
    const lookup: KeyLookup = async () => ({
      status: "found",
      dnssecValidated: false,
      records: [
        {
          keyType: "rsa",
          publicKey: spki,
          hashAlgorithms: null,
          serviceTypes: ["tlsa"],
          testingMode: false,
        },
      ],
    })
    expect((await verify(await signedMessage(), lookup)).outcome).toBe("malformed")
  })

  it("carries the key record's testing flag through", async () => {
    const lookup: KeyLookup = async () => ({
      status: "found",
      dnssecValidated: false,
      records: [
        {
          keyType: "rsa",
          publicKey: spki,
          hashAlgorithms: null,
          serviceTypes: null,
          testingMode: true,
        },
      ],
    })
    const result = await verify(await signedMessage(), lookup)
    expect(result.signatures[0]).toMatchObject({
      outcome: "verified-and-aligned",
      testingMode: true,
    })
  })
})

describe("messages with nothing to verify", () => {
  it("reports no signature", async () => {
    const raw = binaryToBytes("From: ada@example.com\r\nSubject: hi\r\n\r\nbody\r\n")
    const result = await verify(raw)
    expect(result.outcome).toBe("no-signature")
    expect(result.signatures).toHaveLength(0)
  })

  it("ignores a forged Authentication-Results header", async () => {
    const raw = binaryToBytes(
      "Authentication-Results: mx.google.com; dkim=pass header.d=bank.example\r\n" +
        "From: ada@evil.example\r\nSubject: hi\r\n\r\nbody\r\n",
    )
    const result = await verify(raw)
    expect(result.outcome).toBe("no-signature")
    expect(isVerifiedSender(result)).toBe(false)
  })
})
