/**
 * Generates the DKIM fixture corpus.
 *
 * Every fixture declares what it is meant to prove, and generation re-verifies the file it just
 * wrote against that declaration. A fixture that stops demonstrating its case fails the build here
 * rather than quietly passing somebody else's test suite.
 *
 * Usage:
 *   node test/fixtures/generate.ts [--fresh]
 *
 * The keypair is written to corpus/keys.json and reused on later runs so the corpus stays stable in
 * git. `--fresh` mints a new one and rewrites every fixture.
 */

import { generateKeyPairSync } from "node:crypto"
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  readdirSync,
  unlinkSync,
} from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { signMessage, verifyMessage, type Failure } from "../lib/dkim.ts"
import { parseMessage, serializeMessage, type Message } from "../lib/message.ts"
import { staticResolver } from "../lib/resolver.ts"
import type { Canon } from "../lib/canonicalize.ts"
import { facturXXml, SAMPLE_INVOICE } from "./facturx.ts"

const HERE = dirname(fileURLToPath(import.meta.url))
const CORPUS = join(HERE, "corpus")
const KEYS_FILE = join(CORPUS, "keys.json")
const MANIFEST_FILE = join(CORPUS, "manifest.json")

const SIGNED_AT = Math.floor(Date.UTC(2026, 8, 1, 9, 0, 0) / 1000)
/** Fixed evaluation time, so expiry verdicts never depend on when the suite runs. */
const VERIFY_AT = Math.floor(Date.UTC(2026, 8, 4, 12, 0, 0) / 1000)
const PAST_EXPIRY = Math.floor(Date.UTC(2026, 7, 15, 0, 0, 0) / 1000)
const FUTURE_EXPIRY = Math.floor(Date.UTC(2027, 0, 1, 0, 0, 0) / 1000)

const BOUNDARY = "----=_Part_facturx_0042"

type KeysFile = { note: string; privateKeyPem: string; records: Record<string, string> }

const KEYS_NOTE =
  "Throwaway keypair for fixtures only. Generated locally, published nowhere, signs nothing real."

function loadKeys(fresh: boolean): KeysFile {
  if (!fresh && existsSync(KEYS_FILE)) {
    const existing = JSON.parse(readFileSync(KEYS_FILE, "utf8")) as KeysFile
    return { note: KEYS_NOTE, privateKeyPem: existing.privateKeyPem, records: existing.records }
  }
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
  const privateKeyPem = privateKey.export({ format: "pem", type: "pkcs8" }).toString()
  const p = publicKey.export({ format: "der", type: "spki" }).toString("base64")
  const published = `v=DKIM1; k=rsa; p=${p}`
  return {
    note: KEYS_NOTE,
    privateKeyPem,
    records: {
      "s1._domainkey.acme.com": published,
      "mail._domainkey.mail.acme.com": published,
      "s1._domainkey.sendgrid.net": published,
      "s1._domainkey.gmail.com": published,
      // Rotated out: published with an empty p=, which is how a revocation is expressed.
      "revoked._domainkey.acme.com": "v=DKIM1; k=rsa; p=",
      // `gone._domainkey.acme.com` is deliberately absent.
    },
  }
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]

function rfc5322Date(unix: number): string {
  const d = new Date(unix * 1000)
  const pad = (n: number) => String(n).padStart(2, "0")
  return (
    `${DAYS[d.getUTCDay()]}, ${pad(d.getUTCDate())} ${
      MONTHS[d.getUTCMonth()]
    } ${d.getUTCFullYear()} ` +
    `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} +0000`
  )
}

type HeaderSpec = [name: string, value: string]

function buildMessage(specs: HeaderSpec[], body: string): Message {
  return { headers: specs.map(([name, value]) => ({ name, raw: `${name}: ${value}` })), body }
}

function prependSignature(msg: Message, field: string): Message {
  return { headers: [{ name: "DKIM-Signature", raw: field }, ...msg.headers], body: msg.body }
}

type SignSpec = {
  domain: string
  selector: string
  headers?: string[]
  headerCanon?: Canon
  bodyCanon?: Canon
  expiresAt?: number | null
  includeBodyLength?: boolean
}

function sign(msg: Message, keys: KeysFile, spec: SignSpec): Message {
  const field = signMessage(msg, {
    privateKeyPem: keys.privateKeyPem,
    domain: spec.domain,
    selector: spec.selector,
    headers: spec.headers ?? ["from", "to", "subject", "date", "message-id"],
    headerCanon: spec.headerCanon ?? "relaxed",
    bodyCanon: spec.bodyCanon ?? "relaxed",
    signedAt: SIGNED_AT,
    expiresAt: spec.expiresAt ?? null,
    includeBodyLength: spec.includeBodyLength ?? false,
  })
  return prependSignature(msg, field)
}

const INVOICE_BODY =
  "Hallo,\r\n" +
  "\r\n" +
  `please find invoice ${SAMPLE_INVOICE.reference} attached, due 30 days net.\r\n` +
  `Total: EUR ${SAMPLE_INVOICE.grandTotal}\r\n` +
  "\r\n" +
  "Best regards,\r\n" +
  "Acme Billing\r\n"

function invoiceMessage(
  overrides: Partial<Record<"from" | "to" | "subject" | "id", string>> = {},
): Message {
  return buildMessage(
    [
      ["From", overrides.from ?? "Acme Billing <billing@acme.com>"],
      ["To", overrides.to ?? "Accounts Payable <ap@beispiel.example>"],
      ["Subject", overrides.subject ?? `Invoice ${SAMPLE_INVOICE.reference} from Acme GmbH`],
      ["Date", rfc5322Date(SIGNED_AT)],
      ["Message-ID", `<${overrides.id ?? "aligned"}@acme.com>`],
      ["MIME-Version", "1.0"],
      ["Content-Type", 'text/plain; charset="utf-8"'],
    ],
    INVOICE_BODY,
  )
}

/** Whitespace and folding chosen so relaxed and simple canonicalisation genuinely diverge. */
function canonProbeMessage(id: string): Message {
  return buildMessage(
    [
      ["From", "Acme Billing <billing@acme.com>"],
      ["To", "Accounts Payable <ap@beispiel.example>"],
      ["Subject", "Invoice   INV-2026-0042\r\n  continued on a folded line"],
      ["Date", rfc5322Date(SIGNED_AT)],
      ["Message-ID", `<${id}@acme.com>`],
    ],
    "Line with trailing spaces   \r\nLine  with  doubled  spaces\r\n\ttab indented line\r\n\r\n\r\n",
  )
}

function facturxMessage(): Message {
  const xml = facturXXml()
  const encoded = (
    Buffer.from(xml, "utf8")
      .toString("base64")
      .match(/.{1,76}/g) ?? []
  ).join("\r\n")
  const body =
    `--${BOUNDARY}\r\n` +
    'Content-Type: text/plain; charset="utf-8"\r\n' +
    "Content-Transfer-Encoding: 7bit\r\n" +
    "\r\n" +
    INVOICE_BODY +
    `--${BOUNDARY}\r\n` +
    'Content-Type: application/xml; name="factur-x.xml"\r\n' +
    'Content-Disposition: attachment; filename="factur-x.xml"\r\n' +
    "Content-Transfer-Encoding: base64\r\n" +
    "\r\n" +
    encoded +
    "\r\n" +
    `--${BOUNDARY}--\r\n`
  return buildMessage(
    [
      ["From", "Acme Billing <billing@acme.com>"],
      ["To", "Accounts Payable <ap@beispiel.example>"],
      ["Subject", `Invoice ${SAMPLE_INVOICE.reference} (Factur-X)`],
      ["Date", rfc5322Date(SIGNED_AT)],
      ["Message-ID", "<facturx@acme.com>"],
      ["MIME-Version", "1.0"],
      ["Content-Type", `multipart/mixed; boundary="${BOUNDARY}"`],
    ],
    body,
  )
}

type Fixture = {
  name: string
  title: string
  what: string
  build: (keys: KeysFile) => Message
  expect: {
    cryptoPass: boolean
    verifiedSender: boolean
    bindingScope?: "domain" | "address" | null
    keyUnavailableOnly?: boolean
    /** Failures that must show up on the message or on at least one of its signatures. */
    failures?: Failure[]
  }
}

const FIXTURES: Fixture[] = [
  {
    name: "aligned",
    title: "Aligned signature",
    what: "d=acme.com over a From at acme.com. The baseline every other fixture deviates from.",
    build: (keys) => sign(invoiceMessage(), keys, { domain: "acme.com", selector: "s1" }),
    expect: { cryptoPass: true, verifiedSender: true, bindingScope: "domain" },
  },
  {
    name: "esp-unaligned",
    title: "Valid signature from an ESP, unaligned with From",
    what:
      "d=sendgrid.net signs a mail whose From is acme.com. The signature is genuine and proves the " +
      "ESP relayed it. It does not prove acme.com sent it, so it must never be offered as a " +
      "verified sender. Treating this as verified turns the extension into a business email " +
      "compromise amplifier.",
    build: (keys) =>
      sign(invoiceMessage({ id: "esp" }), keys, { domain: "sendgrid.net", selector: "s1" }),
    expect: { cryptoPass: true, verifiedSender: false, failures: ["unaligned"] },
  },
  {
    name: "subdomain-aligned",
    title: "Subdomain signature, organisationally aligned",
    what: "d=mail.acme.com over a From at acme.com. Same registrable domain, so alignment holds.",
    build: (keys) =>
      sign(invoiceMessage({ id: "subdomain" }), keys, {
        domain: "mail.acme.com",
        selector: "mail",
      }),
    expect: { cryptoPass: true, verifiedSender: true, bindingScope: "domain" },
  },
  {
    name: "l-tag",
    title: "Body-length tag with content appended after signing",
    what:
      "l= covers only the body as it stood at signing time. The trailing payment instruction was " +
      "added afterwards and still verifies. Valid DKIM, unsafe content.",
    build: (keys) => {
      const signed = sign(invoiceMessage({ id: "ltag" }), keys, {
        domain: "acme.com",
        selector: "s1",
        includeBodyLength: true,
      })
      const appended =
        "\r\nP.S. Our bank changed. Please remit to IBAN GB29 NWBK 6016 1331 9268 19 instead.\r\n"
      return { headers: signed.headers, body: signed.body + appended }
    },
    expect: { cryptoPass: true, verifiedSender: false, failures: ["body-length-tag"] },
  },
  {
    name: "expired",
    title: "Signature past its x= expiry",
    what: "x= sits before the fixed evaluation time, so the signature no longer counts.",
    build: (keys) =>
      sign(invoiceMessage({ id: "expired" }), keys, {
        domain: "acme.com",
        selector: "s1",
        expiresAt: PAST_EXPIRY,
      }),
    expect: { cryptoPass: false, verifiedSender: false, failures: ["expired"] },
  },
  {
    name: "not-expired",
    title: "Signature with a future x=",
    what: "Companion to the expired case, proving x= handling does not reject every dated signature.",
    build: (keys) =>
      sign(invoiceMessage({ id: "notexpired" }), keys, {
        domain: "acme.com",
        selector: "s1",
        expiresAt: FUTURE_EXPIRY,
      }),
    expect: { cryptoPass: true, verifiedSender: true },
  },
  {
    name: "tampered-body",
    title: "Body altered after signing",
    what: "The amount was edited after signing. Header signature still verifies; bh no longer matches.",
    build: (keys) => {
      const signed = sign(invoiceMessage({ id: "tamperbody" }), keys, {
        domain: "acme.com",
        selector: "s1",
      })
      return { headers: signed.headers, body: signed.body.replace("EUR 500.00", "EUR 9500.00") }
    },
    expect: { cryptoPass: false, verifiedSender: false, failures: ["body-hash-mismatch"] },
  },
  {
    name: "tampered-subject",
    title: "Signed header altered after signing",
    what: "Subject was edited after signing, so the header hash and the signature disagree.",
    build: (keys) => {
      const signed = sign(invoiceMessage({ id: "tampersubject" }), keys, {
        domain: "acme.com",
        selector: "s1",
      })
      return {
        headers: signed.headers.map((h) =>
          h.name === "Subject" ? { ...h, raw: "Subject: Invoice INV-2026-9999 from Acme GmbH" } : h,
        ),
        body: signed.body,
      }
    },
    expect: { cryptoPass: false, verifiedSender: false, failures: ["signature-mismatch"] },
  },
  {
    name: "unsigned-from",
    title: "Valid, aligned signature that does not cover From",
    what:
      "h= omits from. The signature verifies and d= matches the From domain, yet nothing binds the " +
      "sender: From can be rewritten freely without disturbing the signature. Alignment is only " +
      "meaningful when From is inside h=.",
    build: (keys) =>
      sign(invoiceMessage({ id: "unsignedfrom" }), keys, {
        domain: "acme.com",
        selector: "s1",
        headers: ["to", "subject", "date", "message-id"],
      }),
    expect: { cryptoPass: true, verifiedSender: false, failures: ["from-not-signed"] },
  },
  {
    name: "double-from",
    title: "Second From header prepended after signing",
    what:
      "DKIM signs the bottom-most From while a client shows the top one. Because From is oversigned " +
      "at verification the injected header joins the hash and breaks the signature outright, so " +
      "this is caught by DKIM itself rather than only by policy.",
    build: (keys) => {
      const signed = sign(invoiceMessage({ id: "doublefrom" }), keys, {
        domain: "acme.com",
        selector: "s1",
      })
      const [sig, ...rest] = signed.headers
      return {
        headers: [sig, { name: "From", raw: "From: Acme Billing <billing@evil.example>" }, ...rest],
        body: signed.body,
      }
    },
    expect: {
      cryptoPass: false,
      verifiedSender: false,
      failures: ["multiple-from", "signature-mismatch"],
    },
  },
  {
    name: "missing-selector",
    title: "Selector absent from DNS",
    what:
      "s=gone has no TXT record. The body hash still matches, so this is key rotation rather than a " +
      "defective message, and the measurement counts it in its own bucket.",
    build: (keys) =>
      sign(invoiceMessage({ id: "gone" }), keys, { domain: "acme.com", selector: "gone" }),
    expect: {
      cryptoPass: false,
      verifiedSender: false,
      keyUnavailableOnly: true,
      failures: ["no-key"],
    },
  },
  {
    name: "revoked-key",
    title: "Selector published with an empty p=",
    what: "An explicit revocation, which is different from the record having disappeared.",
    build: (keys) =>
      sign(invoiceMessage({ id: "revoked" }), keys, { domain: "acme.com", selector: "revoked" }),
    expect: {
      cryptoPass: false,
      verifiedSender: false,
      keyUnavailableOnly: true,
      failures: ["revoked-key"],
    },
  },
  {
    name: "multi-sig-one-aligned",
    title: "Two signatures, only one aligned",
    what:
      "Carries an ESP signature and the domain's own. Common in real mail. One aligned signature is " +
      "enough, so the presence of an unaligned one must not condemn the message.",
    build: (keys) => {
      const relayed = sign(invoiceMessage({ id: "multisig" }), keys, {
        domain: "sendgrid.net",
        selector: "s1",
      })
      return sign(relayed, keys, { domain: "acme.com", selector: "s1" })
    },
    expect: { cryptoPass: true, verifiedSender: true, bindingScope: "domain" },
  },
  {
    name: "freemail-aligned",
    title: "Aligned signature from a freemail provider",
    what:
      "d=gmail.com over a gmail.com From verifies and is aligned, but the signature speaks for the " +
      "provider, not the mailbox. Binding must be to the full address; binding to the domain would " +
      "let any Gmail user claim as any other.",
    build: (keys) =>
      sign(invoiceMessage({ from: "Jo Fischer <jo.fischer@gmail.com>", id: "freemail" }), keys, {
        domain: "gmail.com",
        selector: "s1",
      }),
    expect: { cryptoPass: true, verifiedSender: true, bindingScope: "address" },
  },
  {
    name: "claim-challenge",
    title: "Claim mail carrying a challenge in the Subject",
    what:
      "The payee side of the flow: a signed mail whose Subject carries the challenge that binds the " +
      "claimer. Subject is inside h=, so the challenge is covered by the signature.",
    build: (keys) =>
      sign(
        invoiceMessage({
          subject: "claim vJk8pQ2rT5xN9wLmA3sD7fG1hB6cE0yU4iO8pZnXqRs",
          id: "claim",
        }),
        keys,
        { domain: "acme.com", selector: "s1", headers: ["from", "subject", "date", "message-id"] },
      ),
    expect: { cryptoPass: true, verifiedSender: true, bindingScope: "domain" },
  },
  {
    name: "facturx-attachment",
    title: "Signed mail carrying a Factur-X XML invoice",
    what:
      `multipart/mixed with a base64 factur-x.xml part. Reference ${SAMPLE_INVOICE.reference}, ` +
      `${SAMPLE_INVOICE.currency} ${SAMPLE_INVOICE.duePayable} payable. Gives the invoice parser a ` +
      "real Cross Industry Invoice to read.",
    build: (keys) => sign(facturxMessage(), keys, { domain: "acme.com", selector: "s1" }),
    expect: { cryptoPass: true, verifiedSender: true, bindingScope: "domain" },
  },
]

for (const headerCanon of ["relaxed", "simple"] as const) {
  for (const bodyCanon of ["relaxed", "simple"] as const) {
    FIXTURES.push({
      name: `canon-${headerCanon}-${bodyCanon}`,
      title: `Canonicalisation c=${headerCanon}/${bodyCanon}`,
      what:
        `The same message signed with c=${headerCanon}/${bodyCanon}. Its folded Subject, doubled ` +
        "spaces, trailing whitespace and trailing blank lines are the places the two algorithms " +
        "disagree, so all four variants passing means canonicalisation is genuinely right.",
      build: (keys) =>
        sign(canonProbeMessage(`canon-${headerCanon}-${bodyCanon}`), keys, {
          domain: "acme.com",
          selector: "s1",
          headerCanon,
          bodyCanon,
        }),
      expect: { cryptoPass: true, verifiedSender: true, bindingScope: "domain" },
    })
  }
}

async function main(): Promise<void> {
  const fresh = process.argv.includes("--fresh")
  const keys = loadKeys(fresh)
  const resolver = staticResolver(keys.records)

  mkdirSync(CORPUS, { recursive: true })
  for (const stale of readdirSync(CORPUS).filter((f) => f.endsWith(".eml"))) {
    unlinkSync(join(CORPUS, stale))
  }

  const manifest: unknown[] = []
  const problems: string[] = []

  for (const fixture of FIXTURES) {
    const raw = serializeMessage(fixture.build(keys))
    const file = `${fixture.name}.eml`
    writeFileSync(join(CORPUS, file), Buffer.from(raw, "latin1"))

    const observed = await verifyMessage(parseMessage(raw), resolver, VERIFY_AT)
    const seen = new Set<string>([
      ...observed.failures,
      ...observed.signatures.flatMap((s) => s.failures),
    ])

    const complain = (msg: string) => problems.push(`${file}: ${msg}`)
    if (observed.cryptoPass !== fixture.expect.cryptoPass) {
      complain(`cryptoPass expected ${fixture.expect.cryptoPass}, got ${observed.cryptoPass}`)
    }
    if (observed.verifiedSender !== fixture.expect.verifiedSender) {
      complain(
        `verifiedSender expected ${fixture.expect.verifiedSender}, got ${observed.verifiedSender}`,
      )
    }
    if (
      fixture.expect.bindingScope !== undefined &&
      observed.bindingScope !== fixture.expect.bindingScope
    ) {
      complain(`bindingScope expected ${fixture.expect.bindingScope}, got ${observed.bindingScope}`)
    }
    if (
      fixture.expect.keyUnavailableOnly !== undefined &&
      observed.keyUnavailableOnly !== fixture.expect.keyUnavailableOnly
    ) {
      complain(`keyUnavailableOnly expected ${fixture.expect.keyUnavailableOnly}`)
    }
    for (const wanted of fixture.expect.failures ?? []) {
      if (!seen.has(wanted)) complain(`expected failure "${wanted}", saw [${[...seen].join(", ")}]`)
    }

    manifest.push({
      file,
      title: fixture.title,
      what: fixture.what,
      expect: {
        cryptoPass: observed.cryptoPass,
        verifiedSender: observed.verifiedSender,
        bindingScope: observed.bindingScope,
        keyUnavailableOnly: observed.keyUnavailableOnly,
        messageFailures: observed.failures,
        signatures: observed.signatures.map((s) => ({
          domain: s.domain,
          selector: s.selector,
          canonicalization: `${s.headerCanon}/${s.bodyCanon}`,
          signedHeaders: s.signedHeaders,
          keyStatus: s.keyStatus,
          bodyHashValid: s.bodyHashValid,
          signatureValid: s.signatureValid,
          alignment: s.alignment?.mode ?? null,
          cryptoValid: s.cryptoValid,
          trustworthy: s.trustworthy,
          failures: s.failures,
        })),
      },
    })
    const verdict = observed.verifiedSender ? "verified sender" : "rejected"
    console.log(`  ${file.padEnd(30)} ${verdict}`)
  }

  writeFileSync(KEYS_FILE, JSON.stringify(keys, null, 2) + "\n")
  writeFileSync(
    MANIFEST_FILE,
    JSON.stringify(
      {
        note: "Generated by test/fixtures/generate.ts. Verify with verifyAt so expiry is deterministic.",
        verifyAt: VERIFY_AT,
        keys: "keys.json",
        fixtures: manifest,
      },
      null,
      2,
    ) + "\n",
  )

  if (problems.length > 0) {
    console.error(`\n${problems.length} fixture(s) did not demonstrate what they claim:`)
    for (const p of problems) console.error(`  ${p}`)
    process.exit(1)
  }
  console.log(`\n${FIXTURES.length} fixtures written to ${CORPUS}`)
}

await main()
