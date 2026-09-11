/**
 * The gate in front of witness building: no pass, no alignment, no witness.
 *
 * The reference verifier's verdict decides, and these cases pin the refusals it produces onto the
 * statuses this service answers with. The unaligned case is signed here rather than taken from the
 * corpus, using the same committed test key and the same independent signer, because a genuinely
 * verifying signature over a From the signer does not own is the only way to reach that branch.
 */

import { describe, expect, it, afterEach } from "vitest"
import { createPrivateKey, createPublicKey } from "node:crypto"
import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { HttpError } from "../src/httpError.js"
import { buildWitness } from "../src/witness/build.js"
import {
  assemble,
  sign,
  type Field,
} from "../../../contracts/circuits/zkEmail/test/vectors/sign.js"
import { withCorpusDns, type CorpusDns } from "./harness/dns.js"
import { messageBytes, vector } from "./harness/vectors.js"

const HERE = dirname(fileURLToPath(import.meta.url))
const KEY_PATH = resolve(
  HERE,
  "../../../contracts/circuits/zkEmail/test/vectors/testKey.INSECURE.pem",
)

const NOW = 1_775_600_000

let dns: CorpusDns | null = null

afterEach(() => {
  dns?.restore()
  dns = null
})

const refusal = async (raw: Uint8Array, resolveKey: CorpusDns["resolveKey"]) => {
  const err = await buildWitness(raw, NOW, resolveKey).then(
    () => null,
    (e: unknown) => e,
  )
  expect(err, "expected a refusal").toBeInstanceOf(HttpError)
  return err as HttpError
}

describe("the reference verifier's verdict is the gate", () => {
  it("refuses an l= tag, which lets content be appended after signing", async () => {
    dns = withCorpusDns()
    const err = await refusal(messageBytes(vector("l-tag")), dns.resolveKey)
    expect(err.status).toBe(422)
    expect(err.options.details?.reason).toBe("l= tag rejected")
  })

  it("refuses an expired signature", async () => {
    dns = withCorpusDns()
    const err = await refusal(messageBytes(vector("expired-x")), dns.resolveKey)
    expect(err.status).toBe(422)
    expect(err.options.details?.reason).toBe("signature expired")
  })

  it("refuses a body that does not hash to the signed bh=", async () => {
    dns = withCorpusDns()
    const raw = messageBytes(vector("invoice-nine-figures"))
    const tampered = Buffer.from(raw)
    // One digit inside the total. The body hash is the only referee, so this cannot get through.
    const at = tampered.indexOf(Buffer.from("744.00", "latin1"))
    expect(at).toBeGreaterThan(0)
    tampered[at] = "9".charCodeAt(0)

    const err = await refusal(tampered, dns.resolveKey)
    expect(err.status).toBe(422)
    expect(err.options.details?.reason).toBe("body hash mismatch")
  })

  it("refuses a message with no signature at all", async () => {
    dns = withCorpusDns()
    const raw = Buffer.from(
      "From: a@b.example\r\nSubject: hi\r\n\r\nno signature here\r\n",
      "latin1",
    )
    const err = await refusal(raw, dns.resolveKey)
    expect(err.options.details?.reason).toBe("no DKIM signature")
  })

  it("refuses an unparseable message", async () => {
    dns = withCorpusDns()
    const err = await refusal(Buffer.from("not a message", "latin1"), dns.resolveKey)
    expect(err.options.details?.reason).toBe("unparseable message")
  })

  it("refuses a verifying signature whose domain is not aligned with From", async () => {
    const priv = createPrivateKey(readFileSync(KEY_PATH, "utf8"))
    const spki = (createPublicKey(priv).export({ type: "spki", format: "der" }) as Buffer).toString(
      "base64",
    )

    const fields: Field[] = [
      { name: "From", value: " Billing <billing@buyer.example>" },
      { name: "To", value: " accounts@third.example" },
      { name: "Subject", value: " Total due GBP 10.00" },
      { name: "Date", value: " Tue, 07 Apr 2026 09:14:22 +0000" },
    ]
    const body = "Total due: 10.00 GBP\r\n"
    const signed = sign(priv, fields, body, {
      // The signer owns harbourfreight.example; the From says buyer.example. Neither is a suffix of the
      // other, so no organizational relationship can be claimed.
      domain: "harbourfreight.example",
      selector: "unaligned",
      h: ["from", "to", "subject", "date"],
      headerCanon: "relaxed",
      bodyCanon: "relaxed",
    })
    const raw = assemble([{ name: "DKIM-Signature", value: signed.field }, ...fields], body)

    dns = withCorpusDns([{ domain: "harbourfreight.example", selector: "unaligned", spki }])
    const err = await refusal(raw, dns.resolveKey)
    expect(err.status).toBe(422)
    expect(err.options.details?.reason).toBe("signing domain is not aligned with the From domain")
  })

  it("accepts a signing domain on a subdomain of the From domain", async () => {
    dns = withCorpusDns()
    const v = vector("subdomain-alignment")
    expect(v.oracle.aligned).toBe(true)
    // A plain body in this one, so the refusal it reaches is the scan window's, not the gate's:
    // the circuit scopes its scan to a text part cut on a signed boundary and this declares none.
    const err = await refusal(messageBytes(v), dns.resolveKey)
    expect(err.options.details?.reason).toBe("the signed headers declare no MIME boundary")
  })
})
