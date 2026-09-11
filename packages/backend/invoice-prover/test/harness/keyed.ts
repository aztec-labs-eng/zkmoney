import { generateKeyPairSync } from "node:crypto"

import {
  binaryToBytes,
  canonicalizeBody,
  parseKeyRecord,
  split,
  verifyMessage,
  type KeyLookup,
} from "@obsidion/mail-core"

import { signMessage } from "../../../../mail-extension/test/lib/dkim.ts"
import {
  fromOctets,
  serializeMessage,
  type Message,
} from "../../../../mail-extension/test/lib/message.ts"

/** A verified message under an RSA key of `modulusLength` bits, generated here. */
export async function keyedInvoice(modulusLength: number): Promise<{
  request: { body: string; headers: string; bodyHash: string | null }
  lookupKey: KeyLookup
}> {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength })
  const spki = publicKey.export({ type: "spki", format: "der" }).toString("base64")
  const record = parseKeyRecord(`v=DKIM1; k=rsa; p=${spki}`)
  if (!("record" in record)) throw new Error(record.reason)
  const lookupKey: KeyLookup = async () => ({
    status: "found",
    records: [record.record],
    dnssecValidated: false,
  })
  const message: Message = {
    headers: [
      ["From", "Billing <billing@nordwind.example>"],
      ["To", "Accounts <ap@payer.example>"],
      ["Subject", "Invoice NW-0001"],
      ["Date", "Wed, 09 Sep 2026 09:00:00 +0000"],
    ].map(([name, value]) => ({ name: name!, raw: `${name}: ${value}` })),
    body: "Invoice NW-0001\r\nTotal due: EUR 120.00\r\nQueries: billing@nordwind.example\r\n",
  }
  const field = signMessage(message, {
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    domain: "nordwind.example",
    selector: "s1",
    headers: ["from", "to", "subject", "date"],
  })
  const raw = fromOctets(
    serializeMessage({
      headers: [{ name: "DKIM-Signature", raw: field }, ...message.headers],
      body: message.body,
    }),
  )
  const verification = await verifyMessage(raw, { lookupKey })
  if (!verification.signedBody) throw new Error(`does not verify: ${verification.reason}`)
  const winner = verification.signatures.find((s) => s.outcome === verification.outcome)
  return {
    request: {
      body: Buffer.from(
        binaryToBytes(canonicalizeBody(verification.signedBody, "relaxed")),
      ).toString("base64"),
      headers: split(raw)?.headers ?? "",
      bodyHash: winner?.tags?.bodyHash ?? null,
    },
    lookupKey,
  }
}
