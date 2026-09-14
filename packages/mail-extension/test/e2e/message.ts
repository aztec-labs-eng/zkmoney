/**
 * The two signed messages the chain is driven over, and where a real one comes from instead.
 *
 * `attached` is a minimal synthetic baseline: an empty text part and a base64 PDF. The v3 proof
 * regression below also exercises nested alternatives, nonempty covers, opaque siblings and
 * epilogue, with economic evidence supplied exclusively by the PDF.
 *
 * `printed` is the same invoice written into the body. It is not a softer version of the target -
 * it is the shape the recursion tree can read TODAY, because a leaf sweeps the signed bytes as they
 * stand and the target's signed bytes are base64. Running both is what makes the gap between them
 * a measurement rather than a claim.
 *
 * `printed-and-attached` carries both: the invoice in the text part AND the same invoice attached.
 * It is the only shape the MONOLITHIC circuit can read, because `zkEmail::part` scopes its scan to a
 * text part cut on the boundary the signed Content-Type declares - `printed` declares none and
 * `attached`'s text part is empty. It is not in the default run; `E2E_SHAPE` selects it, and
 * `circuits/zkEmail/test/vectors/proverToml.ts` builds the monolith's Prover.toml from it, so the
 * two designs can be measured over one set of signed bytes.
 *
 * The signatures are real RSA-2048 over real canonicalised bytes; the key is the corpus keypair,
 * which is minted locally and published nowhere. `E2E_EML` replaces all of this with a message a
 * human exported from their own mailbox, verified against DNS.
 */

import { readFileSync } from "node:fs"
import { basename, dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import type { KeyLookup } from "@obsidion/mail-core"
import { parseKeyRecord } from "@obsidion/mail-core"

import { INVOICE, INVOICE_LINES } from "./invoice.ts"
import { pdfInvoice } from "./pdf.ts"
import { signMessage } from "../lib/dkim.ts"
import { fromOctets, serializeMessage, type Message } from "../lib/message.ts"

const HERE = dirname(fileURLToPath(import.meta.url))
const KEYS = resolve(HERE, "../fixtures/corpus/keys.json")

/** Fixed, so the same run twice produces the same bytes and the same proofs. */
const SIGNED_AT = Math.floor(Date.UTC(2026, 8, 9, 9, 0, 0) / 1000)

const BOUNDARY = "----=_Part_invoice_0413"

export interface DemoMessage {
  name: "attached" | "printed" | "printed-and-attached" | "supplied"
  /** One line, printed above the run. */
  shape: string
  raw: Uint8Array
  /** Null for a supplied message: its key is published in DNS, not here. */
  lookupKey: KeyLookup | null
  /** The PDF as the message carries it, for a shape that carries one. */
  pdf: Uint8Array | null
}

interface KeysFile {
  privateKeyPem: string
  records: Record<string, string>
}

const keys = (): KeysFile => JSON.parse(readFileSync(KEYS, "utf8")) as KeysFile

/** The corpus's own records, so nothing in a default run touches DNS. */
function staticLookup(records: Record<string, string>): KeyLookup {
  return async (selector, domain) => {
    const text = records[`${selector}._domainkey.${domain}`]
    if (text === undefined) return { status: "no-record", reason: `${selector}.${domain} unknown` }
    const parsed = parseKeyRecord(text)
    return "record" in parsed
      ? { status: "found", records: [parsed.record], dnssecValidated: false }
      : { status: "malformed", reason: parsed.reason }
  }
}

const headers = (specs: [string, string][]): Message["headers"] =>
  specs.map(([name, value]) => ({ name, raw: `${name}: ${value}` }))

const RFC5322_DATE = "Wed, 09 Sep 2026 09:00:00 +0000"

/** 76 columns, which is what every mail agent wraps base64 at. */
const base64Lines = (bytes: Uint8Array): string =>
  (
    Buffer.from(bytes)
      .toString("base64")
      .match(/.{1,76}/g) ?? []
  ).join("\r\n")

function signed(message: Message, signContentType = true): Uint8Array {
  const field = signMessage(message, {
    privateKeyPem: keys().privateKeyPem,
    domain: INVOICE.domain,
    selector: INVOICE.selector,
    // Content-Type is signed because the part boundary is what a reader cuts the body on, and an
    // unsigned boundary is a boundary anyone may move.
    headers: ["from", "to", "subject", "date", "message-id", "mime-version", ...(signContentType ? ["content-type"] : [])],
    headerCanon: "relaxed",
    bodyCanon: "relaxed",
    signedAt: SIGNED_AT,
  })
  const withSignature: Message = {
    headers: [{ name: "DKIM-Signature", raw: field }, ...message.headers],
    body: message.body,
  }
  return fromOctets(serializeMessage(withSignature))
}

function envelope(contentType: string, body: string, id: string): Message {
  return {
    headers: headers([
      ["From", `${INVOICE.payee} Billing <${INVOICE.from}>`],
      ["To", `Accounts Payable <${INVOICE.to}>`],
      ["Subject", INVOICE.subject],
      ["Date", RFC5322_DATE],
      ["Message-ID", `<${id}@${INVOICE.domain}>`],
      ["MIME-Version", "1.0"],
      ["Content-Type", contentType],
    ]),
    body,
  }
}

/** A locally generated PDF in the canonical single-attachment proof profile. */
export function attachedBytesMessage(pdf: Uint8Array, id = "invoice-pdf-v3"): DemoMessage {
  const filename = "invoice.pdf"
  const body = [
    `--${BOUNDARY}`,
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: 7bit", "", "",
    `--${BOUNDARY}`,
    `Content-Type: application/pdf; name="${filename}"`,
    "Content-Transfer-Encoding: base64",
    `Content-Disposition: attachment; filename="${filename}"`, "",
    base64Lines(pdf), `--${BOUNDARY}--`, "",
  ].join("\r\n")
  return {
    name: "supplied",
    shape: "synthetic PDF with complete attachment binding",
    raw: signed(envelope(`multipart/mixed; boundary="${BOUNDARY}"`, body, id)),
    lookupKey: staticLookup(keys().records),
    pdf,
  }
}

/** A normal MIME wrapper whose deliberately conflicting cover details must never select payment. */
export function coveredPdfMessage(pdf: Uint8Array, id = "covered-invoice-pdf-v3", signContentType = true): DemoMessage {
  const alternative = "invoice-alternatives"
  const body = [
    "This message contains a PDF invoice.",
    `--${BOUNDARY}`,
    `Content-Type: multipart/alternative; boundary=\"${alternative}\"`, "",
    `--${alternative}`,
    "Content-Type: text/plain; charset=utf-8", "",
    "Please see the attached invoice. This cover is not invoice evidence.",
    "Total Due GBP 999999.99", "IBAN: GB82 WEST 1234 5698 7654 32",
    "Payment reference: COVER-ONLY",
    ...Array.from({ length: 12 }, () => "This cover paragraph is carried across proof chunks and cannot supply payment fields."),
    `--${alternative}`,
    "Content-Transfer-Encoding: quoted-printable",
    "Content-Type: text/html; charset=utf-8", "",
    "<html><body><p>Total Due USD 777777.77</p><p>Please open the invoice PDF.</p></body></html>",
    `--${alternative}--`,
    `--${BOUNDARY}`,
    "Content-Type: image/png", "Content-Transfer-Encoding: base64", "",
    "aW1hZ2U=",
    `--${BOUNDARY}`,
    "Content-Transfer-Encoding: BASE64",
    "Content-Disposition: attachment;", " filename=\"invoice.pdf\"",
    "cOnTeNt-TyPe: application/pdf;", " name=\"invoice.pdf\"", "",
    base64Lines(pdf),
    `--${BOUNDARY}`,
    "Content-Type: text/plain", "",
    "Questions about this message? Contact the sender. Total Due EUR 888888.88",
    `--${BOUNDARY}--`,
    "End of message. This epilogue is authenticated transport, not invoice evidence.", "",
  ].join("\r\n")
  return {
    name: "supplied",
    shape: "synthetic PDF with nested alternatives, conflicting cover amounts, image and epilogue",
    raw: signed(envelope(`multipart/mixed; boundary=\"${BOUNDARY}\"`, body, id), signContentType),
    lookupKey: staticLookup(keys().records),
    pdf,
  }
}

/**
 * The target shape. `pad` widens the PDF so the signed body spans more than one chunk, because a
 * tree that never folds does not demonstrate the thing the tree is for.
 */
export function attachedMessage(pad = 3600): DemoMessage {
  const pdf = pdfInvoice(INVOICE_LINES, pad)
  const filename = `invoice-${INVOICE.reference}.pdf`
  const body =
    `--${BOUNDARY}\r\n` +
    "Content-Type: text/plain; charset=utf-8\r\n" +
    "Content-Transfer-Encoding: 7bit\r\n" +
    "\r\n" +
    "\r\n" +
    `--${BOUNDARY}\r\n` +
    `Content-Type: application/pdf; name="${filename}"\r\n` +
    "Content-Transfer-Encoding: base64\r\n" +
    `Content-Disposition: attachment; filename="${filename}"\r\n` +
    "\r\n" +
    `${base64Lines(pdf)}\r\n` +
    `--${BOUNDARY}--\r\n`

  const contentType = `multipart/mixed; boundary="${BOUNDARY}"`
  return {
    name: "attached",
    shape: "text body EMPTY, invoice in a base64 PDF part",
    raw: signed(envelope(contentType, body, "invoice-attached")),
    lookupKey: staticLookup(keys().records),
    pdf,
  }
}

/**
 * A real PDF in the attached shape: the file at `path` as the one part, signed with the harness key.
 * The signature is the harness's and says nothing about the supplier; every step after it runs
 * over a document a producer wrote, which is what the reader and the lanes are measured against.
 */
export function attachedPdfMessage(path: string): DemoMessage {
  const pdf = new Uint8Array(readFileSync(path))
  const filename = basename(path)
  const body =
    `--${BOUNDARY}\r\n` +
    "Content-Type: text/plain; charset=utf-8\r\n" +
    "Content-Transfer-Encoding: 7bit\r\n" +
    "\r\n" +
    "\r\n" +
    `--${BOUNDARY}\r\n` +
    `Content-Type: application/pdf; name="${filename}"\r\n` +
    "Content-Transfer-Encoding: base64\r\n" +
    `Content-Disposition: attachment; filename="${filename}"\r\n` +
    "\r\n" +
    `${base64Lines(pdf)}\r\n` +
    `--${BOUNDARY}--\r\n`

  const contentType = `multipart/mixed; boundary="${BOUNDARY}"`
  return {
    name: "supplied",
    shape: `${filename}, ${pdf.length} bytes, attached and signed with the harness key`,
    raw: signed(envelope(contentType, body, `invoice-${filename}`)),
    lookupKey: staticLookup(keys().records),
    pdf,
  }
}

/**
 * The invoice printed in the text part, with the same invoice attached beside it.
 *
 * `pad` is the attachment's, and defaults low: this shape exists to be proved by the monolithic
 * circuit, whose `SIGNED_MAX_LEN` is 8,192 bytes against the tree's unbounded body.
 */
export function printedAndAttachedMessage(pad = 1200): DemoMessage {
  const pdf = pdfInvoice(INVOICE_LINES, pad)
  const filename = `invoice-${INVOICE.reference}.pdf`
  const body =
    `--${BOUNDARY}\r\n` +
    "Content-Type: text/plain; charset=utf-8\r\n" +
    "Content-Transfer-Encoding: 7bit\r\n" +
    "\r\n" +
    `${INVOICE_LINES.join("\r\n")}\r\n` +
    `--${BOUNDARY}\r\n` +
    `Content-Type: application/pdf; name="${filename}"\r\n` +
    "Content-Transfer-Encoding: base64\r\n" +
    `Content-Disposition: attachment; filename="${filename}"\r\n` +
    "\r\n" +
    `${base64Lines(pdf)}\r\n` +
    `--${BOUNDARY}--\r\n`

  const contentType = `multipart/mixed; boundary="${BOUNDARY}"`
  return {
    name: "printed-and-attached",
    shape: "invoice in the text part, and attached as a base64 PDF",
    raw: signed(envelope(contentType, body, "invoice-printed-attached")),
    lookupKey: staticLookup(keys().records),
    pdf,
  }
}

/**
 * The same invoice printed into the body, with no attachment at all. It ends on a contact line
 * naming the sender, because the escrow funds only a signed body that prints its From domain.
 */
export function printedMessage(
  lines: readonly string[] = INVOICE_LINES,
  /** A fresh id signs a fresh copy: its own signature, so its own invoice nullifier. */
  id = "invoice-printed",
): DemoMessage {
  const contentType = "text/plain; charset=utf-8"
  const body = `${[...lines, "", `Queries: ${INVOICE.from}`].join("\r\n")}\r\n`
  return {
    name: "printed",
    shape: "invoice printed in the signed text body",
    raw: signed(envelope(contentType, body, id)),
    lookupKey: staticLookup(keys().records),
    pdf: null,
  }
}

/** A message a human exported from their own mailbox. Its key is resolved over DNS, not here. */
export function suppliedMessage(path: string): DemoMessage {
  return {
    name: "supplied",
    shape: `${path}, verified against DNS`,
    raw: new Uint8Array(readFileSync(path)),
    lookupKey: null,
    pdf: null,
  }
}
