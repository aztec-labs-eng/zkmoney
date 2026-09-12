/**
 * The invoice the handoff run pays, signed by the corpus key.
 *
 * `scripts/e2e/invoice.ts` is the multipart message the scan lane is measured on, and its signed
 * body prints no email address. A leaf publishes `invoice_dkim::payee_field` only for a domain it
 * finds printed after an '@' in its own window, and `buildInvoiceWitness` refuses leaves that do
 * not name the payee — so a run that proves for real needs a body that prints the sender.
 *
 * Multipart, because the prover's witness builder reads the signed headers for a MIME boundary and
 * refuses a message that declares none. Both parts are 7bit and only the text part prints figures:
 * the leaves scan the canonicalised signed body, so a second copy of every figure would be a second
 * set of candidates for the in-circuit classifier to weigh for nothing.
 *
 * The figures are the other fixture's: 1,135.00 + 215.65 is the total, which is the signal the
 * classifier picks a payable figure by.
 */

import { createPrivateKey, createPublicKey } from "node:crypto"
import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { assemble, sign, type Field } from "../../../../contracts/circuits/zkEmail/test/vectors/sign.js"

const HERE = dirname(fileURLToPath(import.meta.url))
const KEY_PATH = resolve(HERE, "../../../../contracts/circuits/zkEmail/test/vectors/testKey.INSECURE.pem")

export const PAYEE_DOMAIN = "nordkabel.example"
export const SELECTOR = "s2026"
export const FROM_ADDRESS = `billing@${PAYEE_DOMAIN}`
export const REFERENCE = "NK-2026-00871"
export const IBAN = "DE89370400440532013000"
export const ACCOUNT_NAME = "Nordkabel GmbH"
/** As a human checks one against a bank statement, which is how an invoice prints it. */
export const FORMATTED_IBAN = "DE89 3704 0044 0532 0130 00"
export const TOTAL = "1350.65"
export const CURRENCY = "EUR"
export const MINOR = 135065n

const BOUNDARY = "----=_nordkabel_2026_00871"

/** ISO codes rather than symbols: the circuit reads the signed bytes as latin1. */
const TEXT = [
  ACCOUNT_NAME,
  `Invoice No: ${REFERENCE}`,
  `Billing enquiries: ${FROM_ADDRESS}`,
  "",
  "Fibre backhaul, 12 month term    890.00 EUR",
  "Managed switch rental            180.00 EUR",
  "Static IP block                   25.00 EUR",
  "Out of hours support              40.00 EUR",
  "Subtotal                       1,135.00 EUR",
  "VAT at 19%                       215.65 EUR",
  "Total due                      1,350.65 EUR",
  "",
  "Please pay to",
  `IBAN: ${FORMATTED_IBAN}`,
  `Account name: ${ACCOUNT_NAME}`,
  "Address: 4 Hafenstrasse",
  "City: Hamburg",
  "Postal code: 20457",
  "Country: DEU",
  "",
  "Balance due 1,350.65 EUR. Thank you for your business.",
  "",
].join("\r\n")

/** The same invoice for a mail client, carrying no figure of its own. */
const HTML = [
  "<html><body>",
  `<p>${ACCOUNT_NAME} — invoice ${REFERENCE}.</p>`,
  "<p>The amounts and the remittance details are in the plain text part of this message.</p>",
  `<p>Questions: <a href="mailto:${FROM_ADDRESS}">${FROM_ADDRESS}</a></p>`,
  "</body></html>",
  "",
].join("\r\n")

const BODY = [
  `--${BOUNDARY}`,
  'Content-Type: text/plain; charset="utf-8"',
  "Content-Transfer-Encoding: 7bit",
  "",
  TEXT,
  `--${BOUNDARY}`,
  'Content-Type: text/html; charset="utf-8"',
  "Content-Transfer-Encoding: 7bit",
  "",
  HTML,
  `--${BOUNDARY}--`,
  "",
].join("\r\n")

export interface SignedInvoice {
  raw: Uint8Array
  /** The signer's key, base64 SPKI, for the DNS stub to publish. */
  spki: string
  domain: string
  selector: string
  fromAddress: string
  subject: string
}

export function signedInvoice(options: { subject?: string; nowSeconds?: number } = {}): SignedInvoice {
  const subject = options.subject ?? `Invoice No: ${REFERENCE} from ${ACCOUNT_NAME}`
  const fields: Field[] = [
    { name: "From", value: ` ${ACCOUNT_NAME} Billing <${FROM_ADDRESS}>` },
    { name: "To", value: " payables@acme.example" },
    { name: "Subject", value: ` ${subject}` },
    { name: "Date", value: " Tue, 01 Sep 2026 09:14:22 +0000" },
    { name: "MIME-Version", value: " 1.0" },
    { name: "Content-Type", value: ` multipart/alternative; boundary="${BOUNDARY}"` },
  ]

  const priv = createPrivateKey(readFileSync(KEY_PATH, "utf8"))
  const spki = (createPublicKey(priv).export({ type: "spki", format: "der" }) as Buffer).toString("base64")

  const signed = sign(priv, fields, BODY, {
    domain: PAYEE_DOMAIN,
    selector: SELECTOR,
    h: ["from", "to", "subject", "date", "mime-version", "content-type"],
    headerCanon: "relaxed",
    bodyCanon: "relaxed",
    // Recent, so `x=`-less signatures and the prover's own clock agree the message is live.
    t: (options.nowSeconds ?? Math.floor(Date.now() / 1000)) - 3600,
  })

  return {
    raw: new Uint8Array(assemble([{ name: "DKIM-Signature", value: signed.field }, ...fields], BODY)),
    spki,
    domain: PAYEE_DOMAIN,
    selector: SELECTOR,
    fromAddress: FROM_ADDRESS,
    subject,
  }
}
