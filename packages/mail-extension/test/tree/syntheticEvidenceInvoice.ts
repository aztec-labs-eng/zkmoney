import { generateKeyPairSync } from "node:crypto"
import type { KeyLookup } from "@obsidion/mail-core"
import { pdfInvoice } from "../e2e/pdf"
import { signMessage } from "../lib/dkim"
import { fromOctets, serializeMessage, type Message } from "../lib/message"

export const PROOF_INVOICE_DOMAIN = "invoice-evidence.example"
export const PROOF_INVOICE_IBAN = "GB82WEST12345698765432"
export const PROOF_INVOICE_NOW = Math.floor(Date.UTC(2026, 8, 11) / 1000)

/** Generated entirely in memory. The ephemeral signing key and invoice are never persisted. */
export function syntheticEvidenceInvoice() {
  const pdf = pdfInvoice(
    [
      "SYNTHETIC INVOICE - NOT PAYABLE",
      "Supplier: Example Proof Ltd",
      `Billing: billing@${PROOF_INVOICE_DOMAIN}`,
      "Subtotal £100,000.00",
      "VAT £20,000.00",
      "Invoice Total £120,000.00",
      "Deposit Received £30,000.00",
      "Credit £10,000.00",
      "BALANCE DUE £80,000.00",
      `IBAN: ${PROOF_INVOICE_IBAN}`,
    ],
    11000,
  )
  const boundary = "synthetic-invoice-evidence"
  const base64 = Buffer.from(pdf)
    .toString("base64")
    .match(/.{1,76}/g)!
    .join("\r\n")
  const message: Message = {
    headers: [
      ["From", `Synthetic Billing <billing@${PROOF_INVOICE_DOMAIN}>`],
      ["To", "Accounts <accounts@buyer.example>"],
      ["Subject", "Synthetic invoice proof regression"],
      ["Date", "Fri, 11 Sep 2026 00:00:00 +0000"],
      ["MIME-Version", "1.0"],
      ["Content-Type", `multipart/mixed; boundary="${boundary}"`],
    ].map(([name, value]) => ({ name, raw: `${name}: ${value}` })),
    body: [
      `--${boundary}`,
      'Content-Type: application/pdf; name="synthetic.pdf"',
      "Content-Transfer-Encoding: base64",
      'Content-Disposition: attachment; filename="synthetic.pdf"',
      "",
      base64,
      `--${boundary}--`,
      "",
    ].join("\r\n"),
  }
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
  const signature = signMessage(message, {
    privateKeyPem: privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    domain: PROOF_INVOICE_DOMAIN,
    selector: "synthetic",
    headers: message.headers.map((header) => header.name.toLowerCase()),
    signedAt: PROOF_INVOICE_NOW - 60,
  })
  const signed = {
    ...message,
    headers: [{ name: "DKIM-Signature", raw: signature }, ...message.headers],
  }
  const lookupKey: KeyLookup = async (selector, domain) => {
    if (selector !== "synthetic" || domain !== PROOF_INVOICE_DOMAIN)
      return { status: "no-record", reason: "not the synthetic signer" }
    return {
      status: "found",
      dnssecValidated: false,
      records: [
        {
          keyType: "rsa",
          publicKey: new Uint8Array(publicKey.export({ format: "der", type: "spki" })),
          hashAlgorithms: null,
          serviceTypes: null,
          testingMode: false,
        },
      ],
    }
  }
  return {
    pdf,
    raw: fromOctets(serializeMessage(signed)),
    headers: signed.headers.map((header) => header.raw).join("\r\n"),
    lookupKey,
  }
}
