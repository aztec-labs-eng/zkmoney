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
import { readArtifact } from "./nodePort"
import { foldClaims, toPublicInputs } from "../../src/prove/tree/claim"
import { HALO_BACK } from "../../src/prove/tree/constants"
import { dkimKeyHashOf, modulusOf, SUPPORTED_RSA_BITS, type RsaBits } from "../../src/prove/tree/dkim"
import { planLeaves } from "../../src/prove/tree/plan"
import { findSender, payeeDomainHash } from "../../src/prove/tree/sender"
import { SHA256_IV } from "../../src/prove/tree/sha256"
import { CHAIN_START, invoiceExtras, leafInputMap } from "../../src/prove/tree/witness"
import { leafWindow } from "../../src/prove/tree/window"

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
 * A body an escrow can act on: one currency, a figure the labels rank, a payout account, and the
 * sender's own address, which the escrow holds to the DKIM From domain.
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
  "Queries: billing@nordwind.example",
  "",
].join("\r\n")

const keys = new Map<RsaBits, { keyPair: CryptoKeyPair; spki: Uint8Array }>()

beforeAll(async () => {
  for (const modulusLength of SUPPORTED_RSA_BITS) {
    const keyPair = (await crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair
    keys.set(modulusLength, {
      keyPair,
      spki: new Uint8Array(await crypto.subtle.exportKey("spki", keyPair.publicKey)),
    })
  }
})

interface Signed {
  from: string
  domain: string
}

const NORDWIND: Signed = { from: "billing@nordwind.example", domain: "nordwind.example" }

/** The same invoice, forwarded and re-signed by a domain it does not name. */
const RELAYED: Signed = { from: "billing@relay.example", domain: "relay.example" }

async function signedMessage({ from, domain }: Signed, bits: RsaBits): Promise<Uint8Array> {
  const headers = [
    `From: Billing <${from}>`,
    "To: accounts@buyer.example",
    "Subject: Invoice INV-2026-0042",
    "Date: Tue, 07 Apr 2026 09:14:22 +0000",
  ]
  const names = ["from", "to", "subject", "date"]
  const bodyHash = encodeBase64(
    await webCrypto.sha256(binaryToBytes(canonicalizeBody(BODY, "relaxed"))),
  )
  const unsigned =
    `DKIM-Signature: v=1; a=rsa-sha256; c=relaxed/relaxed; d=${domain};` +
    ` s=s2026; t=1775553262; h=${names.join(":")}; bh=${bodyHash}; b=`

  let block = ""
  for (const name of names) {
    block += canonicalizeHeaderField(headers.find((h) => h.toLowerCase().startsWith(`${name}:`))!, "relaxed") + "\r\n"
  }
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      keys.get(bits)!.keyPair.privateKey,
      binaryToBytes(block + canonicalizeHeaderField(stripSignatureValue(unsigned), "relaxed")),
    ),
  )
  return binaryToBytes(
    [unsigned + encodeBase64(signature), ...headers].join("\r\n") + "\r\n\r\n" + BODY,
  )
}

const keyFound = (bits: RsaBits): KeyLookup => async () => ({
  status: "found",
  records: [
    {
      keyType: "rsa",
      publicKey: keys.get(bits)!.spki,
      hashAlgorithms: null,
      serviceTypes: null,
      testingMode: false,
    },
  ],
  dnssecValidated: true,
})

/**
 * The escrow's verdict over one signed message, the leaves pointing at `@pointAt` where the body
 * prints it, as the prover does for the From domain.
 */
async function decide(message: Signed, pointAt: string, bits: RsaBits = 2048): Promise<bigint[]> {
  if (!existsSync(ARTIFACT)) {
    throw new Error("compile invoiceTree/finalize first — see this file's header")
  }
  const verification = await verifyMessage(await signedMessage(message, bits), {
    now: NOW * 1000,
    lookupKey: keyFound(bits),
  })
  expect(verification.outcome).toBe("verified-and-aligned")

  // What `bh=` covers, which is what the leaves must hash.
  const body = binaryToBytes(canonicalizeBody(verification.signedBody!, "relaxed"))
  const { plan, claims } = await executeLeaves(body, pointAt)
  const whole = foldClaims(claims)

  const extras = await invoiceExtras(verification.preimage!, body, plan, whole, NOW)

  const noir = new Noir(JSON.parse(readFileSync(ARTIFACT, "utf8")))
  const { returnValue } = await noir.execute({
    body: toPublicInputs(whole),
    dkim: extras.dkim,
    candidates: extras.candidates,
    now: extras.now,
  } as never)
  return (returnValue as string[]).map((f) => BigInt(f))
}

describe.each(SUPPORTED_RSA_BITS)("the escrow's invoice decision, %i-bit key", (bits) => {
  it(
    "runs over the two witnesses built here",
    async () => {
      const [payee, amount, currency, reference, nullifier, signerKeyHash, ibanHash] = await decide(
        NORDWIND,
        NORDWIND.domain,
        bits,
      )

      // The figure the invoice names as owed, read out of the signed bytes by the leaves and scored
      // by the escrow. Nothing on this side handed it in.
      expect(amount).toBe(120000n)
      expect(currency).toBe(BigInt(GBP))
      expect(ibanHash).not.toBe(0n)
      // The commitment's payee field: what the note must be locked to.
      expect(payee).toBe(payeeDomainHash("nordwind.example"))
      // The entry `set_dkim_key` admits for this key under its `d=`, at the key's own width.
      expect(signerKeyHash).toBe(
        dkimKeyHashOf(NORDWIND.domain, await modulusOf(keys.get(bits)!.spki)),
      )
      expect(nullifier).not.toBe(0n)
      // `sweep::scan_reference` is a placeholder, so the escrow publishes no reference.
      expect(reference).toBe(0n)
    },
    600_000,
  )
})

describe("an invoice that does not name its sender", () => {
  it(
    "is refused when the relay's domain is printed nowhere in it",
    async () => {
      await expect(decide(RELAYED, RELAYED.domain)).rejects.toThrow(/does not name the From domain/)
    },
    600_000,
  )

  it(
    "is refused when the supplier's printed address stands in for the relay's",
    async () => {
      await expect(decide(RELAYED, NORDWIND.domain)).rejects.toThrow(
        /does not name the From domain/,
      )
    },
    600_000,
  )

  it(
    "has no leaf witness for a pointer off the '@'",
    async () => {
      const body = binaryToBytes(canonicalizeBody(BODY, "relaxed"))
      const [chunk] = planLeaves(body).chunks
      const window = leafWindow(body, chunk!)
      const found = findSender(window, HALO_BACK + chunk!.len, "nordwind.example")!
      const inputs = (sender: { at: number; len: number }) =>
        leafInputMap({
          chunk: chunk!,
          window,
          shaStateIn: Array.from(SHA256_IV),
          candChainIn: CHAIN_START.candChain,
          refStateIn: CHAIN_START.refState,
          inflateBitIn: CHAIN_START.inflateBit,
          sender,
        })
      const leaf = new Noir(readArtifact("leafFinal"))
      await expect(leaf.execute(inputs(found) as never)).resolves.toBeDefined()
      await expect(
        leaf.execute(inputs({ at: found.at + 1, len: found.len - 1 }) as never),
      ).rejects.toThrow()
    },
    600_000,
  )
})
