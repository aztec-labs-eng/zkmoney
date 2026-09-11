import { createHash } from "node:crypto"
import { describe, expect, it } from "vitest"

import { candidateAnchors } from "../src/prove/anchors.js"
import { ProveFailure, createProverClient } from "../src/prove/proverClient.js"
import { proofReference, provenTotal } from "../src/prove/publicInputs.js"
import { canonicaliseBody } from "../src/mailcore/dkim.js"

const hex = (n: bigint) => `0x${n.toString(16)}`

/** A proof of £744.00, as the prover hands one back: fields, and the names the circuit publishes. */
const response = (over: Record<string, string> = {}) => ({
  now: 1_760_000_000,
  proof: ["0x01", "0x02"],
  publicInputFields: ["0x03"],
  publicInputs: {
    now: hex(1_760_000_000n),
    payeeDomainHash: "0x0a",
    amount: hex(74_400n),
    currency: hex(0x474250n),
    reference: "0x0b",
    nullifier: "0x0c",
    signerKeyHash: "0x0d",
    ibanHash: "0x0e",
    ...over,
  },
})

const ok = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  })

const refusal = (status: number, reason: string) =>
  new Response(JSON.stringify({ error: "no", reason }), { status })

/** A message whose `bh=` is genuinely the hash of its body, which is all an anchor needs. */
function signedMessage(body: string): Uint8Array {
  const bh = createHash("sha256").update(canonicaliseBody(body, "simple")).digest("base64")
  const headers = [
    "From: billing@harbourfreight.example",
    "Subject: Your invoice is ready",
    `DKIM-Signature: v=1; a=rsa-sha256; c=relaxed/simple; d=harbourfreight.example; s=k1; h=from:subject; bh=${bh}; b=AAAA`,
  ].join("\r\n")
  return Buffer.from(`${headers}\r\n\r\n${body}`, "latin1")
}

const BODY = "<p>Total due: £744.00</p>\r\n<p>VAT £124.00</p>"

describe("the prover client", () => {
  it("sends the message as base64 and the anchors beside it", async () => {
    let sent: { url: string; init: RequestInit } | null = null
    const client = createProverClient({
      baseUrl: "https://prover.test",
      authToken: "shhh",
      fetchImpl: (async (url: string, init: RequestInit) => {
        sent = { url, init }
        return ok(response())
      }) as unknown as typeof fetch,
    })

    await client.prove({ message: Buffer.from("hello"), anchors: { candidateOffsets: [4, 9] } })

    expect(sent!.url).toBe("https://prover.test/prove")
    expect((sent!.init.headers as Record<string, string>).authorization).toBe("Bearer shhh")
    const body = JSON.parse(String(sent!.init.body))
    expect(Buffer.from(body.message, "base64").toString()).toBe("hello")
    expect(body.anchors).toEqual({ candidateOffsets: [4, 9] })
  })

  it("reads the total the circuit published, in both the circuit's units and the digest's", async () => {
    const client = createProverClient({
      baseUrl: "https://prover.test",
      fetchImpl: (async () => ok(response())) as unknown as typeof fetch,
    })
    const total = provenTotal(await client.prove({ message: Buffer.from("x") }))
    expect(total).toMatchObject({ amountMinor: "74400", value: "744.00", currency: "GBP" })
    expect(total.proofRef).toMatch(/^sha256:[0-9a-f]{64}$/)
  })

  it("refuses a currency that is not three ASCII letters", async () => {
    const client = createProverClient({
      baseUrl: "https://prover.test",
      fetchImpl: (async () => ok(response({ currency: "0x01" }))) as unknown as typeof fetch,
    })
    const proof = await client.prove({ message: Buffer.from("x") })
    expect(() => provenTotal(proof)).toThrow(/no ISO currency/)
  })

  it("names a proof by its own fields, so two proofs never share a reference", () => {
    const one = proofReference(response())
    expect(proofReference(response())).toBe(one)
    expect(proofReference({ ...response(), proof: ["0x01", "0x99"] })).not.toBe(one)
  })

  it("treats an anchor mismatch as permanent and a busy prover as worth retrying", async () => {
    const answer = (res: Response) =>
      createProverClient({
        baseUrl: "https://prover.test",
        fetchImpl: (async () => res) as unknown as typeof fetch,
      })

    await expect(
      answer(refusal(409, "anchor_mismatch")).prove({ message: Buffer.from("x") }),
    ).rejects.toMatchObject({ retryable: false, status: 409 })
    await expect(
      answer(refusal(422, "dkim_fail")).prove({ message: Buffer.from("x") }),
    ).rejects.toMatchObject({ retryable: false })
    await expect(
      answer(refusal(503, "circuit_unavailable")).prove({ message: Buffer.from("x") }),
    ).rejects.toMatchObject({ retryable: true })
    await expect(
      answer(refusal(429, "rate_limited")).prove({ message: Buffer.from("x") }),
    ).rejects.toMatchObject({ retryable: true })
  })

  it("treats an unreachable prover as worth retrying", async () => {
    const client = createProverClient({
      baseUrl: "https://prover.test",
      fetchImpl: (async () => {
        throw new Error("ECONNREFUSED")
      }) as unknown as typeof fetch,
    })
    await expect(client.prove({ message: Buffer.from("x") })).rejects.toMatchObject({
      retryable: true,
    })
  })

  it("rejects an answer that is missing a public input", async () => {
    const short = response()
    delete (short.publicInputs as Record<string, string>).ibanHash
    const client = createProverClient({
      baseUrl: "https://prover.test",
      fetchImpl: (async () => ok(short)) as unknown as typeof fetch,
    })
    await expect(client.prove({ message: Buffer.from("x") })).rejects.toBeInstanceOf(ProveFailure)
  })
})

describe("the candidate hint", () => {
  it("offsets every currency figure in the canonicalised signed body", () => {
    const anchors = candidateAnchors(signedMessage(BODY), 1_760_000_000)
    const canonical = canonicaliseBody(BODY, "simple").toString("latin1")
    // The offset is the figure's first digit, not its currency mark: a figure need not carry one,
    // and the document's stated currency covers those that do not.
    expect(anchors?.candidateOffsets).toEqual([
      canonical.indexOf("744.00"),
      canonical.indexOf("124.00"),
    ])
  })

  it("sends nothing when the signature the prover would pick is not forced", () => {
    // `l=` lets content be appended after signing, so the prover skips it — and with no signature
    // left, guessing which body the circuit reads would invent a 409.
    const bh = createHash("sha256").update(canonicaliseBody(BODY, "simple")).digest("base64")
    const withLength = Buffer.from(
      `From: billing@harbourfreight.example\r\nDKIM-Signature: v=1; d=harbourfreight.example; s=k1; l=10; bh=${bh}; b=AAAA\r\n\r\n${BODY}`,
      "latin1",
    )
    expect(candidateAnchors(withLength, 1_760_000_000)).toBeUndefined()
    expect(candidateAnchors(Buffer.from("not a message"), 1_760_000_000)).toBeUndefined()
  })

  it("sends nothing when no reconstruction hashes to what was signed", () => {
    const wrong = Buffer.from(
      `From: billing@harbourfreight.example\r\nDKIM-Signature: v=1; d=harbourfreight.example; s=k1; bh=AAAA; b=AAAA\r\n\r\n${BODY}`,
      "latin1",
    )
    expect(candidateAnchors(wrong, 1_760_000_000)).toBeUndefined()
  })
})
