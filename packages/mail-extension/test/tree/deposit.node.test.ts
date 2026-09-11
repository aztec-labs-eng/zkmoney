/**
 * One DKIM-signed invoice, from the message to what the escrow would deposit against.
 *
 * `PaylinkEmail::deposit_with_invoice` decides everything ABOUT AN INVOICE in one pure function —
 * `invoice_escrow::finalize` over the folded claim, the DKIM witness and the candidate list. The
 * private function around it adds the leaf verifications, the note and the token pull, which need a
 * node. This runs the pure half over witnesses built here from a real signature, so the answer is
 * the escrow's own: it verifies RSA over the header, holds the body digest to `bh=`, replays the
 * chain the leaves folded, scores the set and reads the payout account.
 *
 * Compile the harness first:
 *
 *     cd packages/contracts/circuits/invoiceTree/finalize && nargo compile
 */

import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { beforeAll, describe, expect, it } from "vitest"

import { Noir } from "@aztec/noir-noir_js"
import {
  binaryToBytes,
  canonicalizeBody,
  canonicalizeHeaderField,
  encodeBase64,
  stripSignatureValue,
  verifyMessage,
  webCrypto,
} from "@obsidion/mail-core"
import type { KeyLookup } from "@obsidion/mail-core"

import { executeLeaves } from "./execute"
import { foldClaims, toPublicInputs } from "../../src/prove/tree/claim"
import { invoiceExtras } from "../../src/prove/tree/witness"

const ARTIFACT = fileURLToPath(
  new URL(
    "../../../contracts/circuits/invoiceTree/finalize/target/invoice_finalize.json",
    import.meta.url,
  ),
)

/** Seconds. After the fixture's `t=`. */
const NOW = 1780000000

const GBP = 0x474250

/**
 * A body an escrow can act on: one currency, a figure the labels rank, and a payout account.
 *
 * Already relaxed-canonical — no trailing blanks, CRLF endings, one trailing CRLF — so the bytes the
 * leaves hash are the bytes `bh=` covers.
 */
const BODY = [
  "Invoice INV-2026-0042",
  "",
  "Consultancy, March\t£1,000.00",
  "VAT at 20%\t£200.00",
  "<b>Total amount due £1,200.00</b>",
  "",
  "IBAN: GB29NWBK60161331926819",
  "",
].join("\r\n")

let keyPair: CryptoKeyPair
let spki: Uint8Array

beforeAll(async () => {
  keyPair = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair
  spki = new Uint8Array(await crypto.subtle.exportKey("spki", keyPair.publicKey))
})

async function signedMessage(): Promise<Uint8Array> {
  const headers = [
    "From: Harbour Freight Billing <billing@harbourfreight.example>",
    "To: accounts@buyer.example",
    "Subject: Invoice INV-2026-0042",
    "Date: Tue, 07 Apr 2026 09:14:22 +0000",
  ]
  const names = ["from", "to", "subject", "date"]
  const bodyHash = encodeBase64(
    await webCrypto.sha256(binaryToBytes(canonicalizeBody(BODY, "relaxed"))),
  )
  const unsigned =
    "DKIM-Signature: v=1; a=rsa-sha256; c=relaxed/relaxed; d=harbourfreight.example;" +
    ` s=s2026; t=1775553262; h=${names.join(":")}; bh=${bodyHash}; b=`

  let block = ""
  for (const name of names) {
    block += canonicalizeHeaderField(headers.find((h) => h.toLowerCase().startsWith(`${name}:`))!, "relaxed") + "\r\n"
  }
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      keyPair.privateKey,
      binaryToBytes(block + canonicalizeHeaderField(stripSignatureValue(unsigned), "relaxed")),
    ),
  )
  return binaryToBytes(
    [unsigned + encodeBase64(signature), ...headers].join("\r\n") + "\r\n\r\n" + BODY,
  )
}

const keyFound = (): KeyLookup => async () => ({
  status: "found",
  records: [
    { keyType: "rsa", publicKey: spki, hashAlgorithms: null, serviceTypes: null, testingMode: false },
  ],
  dnssecValidated: true,
})

describe("the escrow's invoice decision", () => {
  it(
    "runs over the two witnesses built here",
    async () => {
      if (!existsSync(ARTIFACT)) {
        throw new Error("compile invoiceTree/finalize first — see this file's header")
      }
      const verification = await verifyMessage(await signedMessage(), {
        now: NOW * 1000,
        lookupKey: keyFound(),
      })
      expect(verification.outcome).toBe("verified-and-aligned")

      // What `bh=` covers, which is what the leaves must hash.
      const body = binaryToBytes(canonicalizeBody(verification.signedBody!, "relaxed"))
      const { plan, claims } = await executeLeaves(body)
      const whole = foldClaims(claims)

      const extras = await invoiceExtras(verification.preimage!, body, plan, whole, NOW)

      const noir = new Noir(JSON.parse(readFileSync(ARTIFACT, "utf8")))
      const { returnValue } = await noir.execute({
        body: toPublicInputs(whole),
        dkim: extras.dkim,
        candidates: extras.candidates,
        now: extras.now,
      } as never)

      const [payeeDomainHash, amount, currency, reference, nullifier, signerKeyHash, ibanHash] = (
        returnValue as string[]
      ).map((f) => BigInt(f))

      // The figure the invoice names as owed, read out of the signed bytes by the leaves and scored
      // by the escrow. Nothing on this side handed it in.
      expect(amount).toBe(120000n)
      expect(currency).toBe(BigInt(GBP))
      expect(ibanHash).not.toBe(0n)
      expect(payeeDomainHash).not.toBe(0n)
      expect(signerKeyHash).not.toBe(0n)
      expect(nullifier).not.toBe(0n)
      // `sweep::scan_reference` is a placeholder, so the escrow publishes no reference.
      expect(reference).toBe(0n)
    },
    600_000,
  )
})
