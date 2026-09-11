/**
 * The link between an on-chain address and a bank account.
 *
 * Every case asks the same question the circuit will: does Bridge's own signature say that paying
 * THIS address pays THAT IBAN, for THIS invoice?
 */
import { createSign, generateKeyPairSync } from "node:crypto"
import express from "express"
import { describe, expect, it } from "vitest"

import {
  AttestationRefused,
  bridgeKeyHash,
  depositAddressHash,
  ibanHash,
  payoutCommitment,
  verifyAttestation,
  webhookDigest,
  webhookPreimage,
} from "../src/pay/index.js"
import { toFieldHex } from "../src/pay/fields.js"
import { createWebhookRouter, type PayoutLedger } from "../src/routes/webhookRouter.js"
import { withServer } from "./harness/withServer.js"

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
const PEM = publicKey.export({ type: "spki", format: "pem" }).toString()

const IBAN = "DE89370400440532013000"
const INTENT = "intent-nordwind"
const TRANSFER = "tr_1"
const ADDRESS = "0xBRIDGEdeposit"
const AMOUNT = "312.40"
/** What Bridge asks to be sent, in the funding token. */
const FUNDED = "341.33"
const NOW = 1_800_000_000

function event(over: Record<string, unknown> = {}, transfer: Record<string, unknown> = {}) {
  return JSON.stringify({
    event_id: "ev_1",
    event_category: "transfer",
    event_type: "transfer.updated",
    event_object: {
      id: TRANSFER,
      state: "awaiting_funds",
      client_reference_id: payoutCommitment(INTENT, { iban: IBAN }),
      amount: AMOUNT,
      source_deposit_instructions: {
        payment_rail: "ethereum",
        to_address: ADDRESS,
        amount: FUNDED,
        currency: "usdc",
      },
      destination: {
        external_account_id: "ext_1",
        currency: "eur",
        payment_rail: "sepa",
        amount: AMOUNT,
      },
      ...transfer,
    },
    ...over,
  })
}

const sign = (body: string, stamp = NOW) =>
  `t=${stamp},v0=${createSign("RSA-SHA256")
    .update(webhookDigest(webhookPreimage(String(stamp), body)))
    .sign(privateKey, "base64")}`

const input = (rawBody: string, over: Record<string, unknown> = {}) => ({
  webhook: { rawBody, signature: sign(rawBody) },
  bridgePublicKey: PEM,
  intentId: INTENT,
  destination: { iban: IBAN },
  transferId: TRANSFER,
  amount: AMOUNT,
  nowSeconds: NOW,
  ...over,
})

describe("the address-to-IBAN attestation", () => {
  it("exposes the inputs the escrow and the invoice proof both check", () => {
    const attestation = verifyAttestation(input(event()))

    expect(attestation.publicInputs).toEqual({
      bridgeKeyHash: bridgeKeyHash(PEM),
      // Equal to what the invoice circuit exposes for the account printed on the invoice.
      ibanHash: ibanHash(IBAN),
      depositAddress: ADDRESS,
      depositAddressHash: depositAddressHash(ADDRESS),
      commitment: payoutCommitment(INTENT, { iban: IBAN }),
      // The payee's side as the invoice leaves write a figure: two places, the code big-endian.
      destinationMinor: toFieldHex(31240n),
      destinationCurrency: toFieldHex(0x455552n),
      // The funding side at the token places, its codes lowercased and packed.
      sourceAmount: toFieldHex(341_330_000_000_000_000_000n),
      sourceCurrency: toFieldHex(0x75736463n),
      sourceRail: toFieldHex(0x657468657265756dn),
    })
    expect(attestation.transferId).toBe(TRANSFER)
  })

  // The commitment is what makes the binding provable rather than asserted.
  it("refuses a reference minted for another invoice or another account", () => {
    for (const client_reference_id of [
      payoutCommitment("intent-other", { iban: IBAN }),
      payoutCommitment(INTENT, { iban: "GB29NWBK60161331926819" }),
      INTENT,
      undefined,
    ]) {
      expect(() => verifyAttestation(input(event({}, { client_reference_id })))).toThrow(
        AttestationRefused,
      )
    }
  })

  it("refuses an unsigned body, a foreign key and a stale timestamp", () => {
    const body = event()
    const other = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey
    const foreign = `t=${NOW},v0=${createSign("RSA-SHA256")
      .update(webhookDigest(webhookPreimage(String(NOW), body)))
      .sign(other, "base64")}`

    expect(() =>
      verifyAttestation(input(body, { webhook: { rawBody: body, signature: "" } })),
    ).toThrow(/signature did not verify/)
    expect(() =>
      verifyAttestation(input(body, { webhook: { rawBody: body, signature: foreign } })),
    ).toThrow(/signature did not verify/)
    expect(() =>
      verifyAttestation(
        input(body, { webhook: { rawBody: body, signature: sign(body, NOW - 3600) } }),
      ),
    ).toThrow(/signature did not verify/)
  })

  // A body edited after signing is what the whole scheme exists to catch.
  it("refuses a swapped deposit address", () => {
    const honest = event()
    const swapped = honest.replace(ADDRESS, "0xATTACKER")
    expect(() =>
      verifyAttestation(input(swapped, { webhook: { rawBody: swapped, signature: sign(honest) } })),
    ).toThrow(/signature did not verify/)
  })

  it("refuses another transfer, another amount, and an event with no address", () => {
    expect(() => verifyAttestation(input(event({}, { id: "tr_other" })))).toThrow(
      /names another transfer/,
    )
    expect(() =>
      verifyAttestation(
        input(
          event(
            {},
            {
              destination: { external_account_id: "ext_1", currency: "eur", amount: "1.00" },
              source_deposit_instructions: { to_address: ADDRESS, amount: "1.00" },
            },
          ),
        ),
      ),
    ).toThrow(/another amount/)
    expect(() => verifyAttestation(input(event({}, { source_deposit_instructions: {} })))).toThrow(
      /no deposit address/,
    )
  })

  it("refuses an event that is not about a transfer", () => {
    expect(() => verifyAttestation(input(event({ event_category: "customer" })))).toThrow(
      /not a transfer event/,
    )
  })

  it("names a rotated key differently, so a registry admits one and not the other", () => {
    const rotated = generateKeyPairSync("rsa", { modulusLength: 2048 })
      .publicKey.export({ type: "spki", format: "pem" })
      .toString()
    expect(bridgeKeyHash(rotated)).not.toBe(bridgeKeyHash(PEM))
    // Whitespace in a PEM is not identity.
    expect(bridgeKeyHash(PEM.replace(/\n/g, "\r\n"))).toBe(bridgeKeyHash(PEM))
  })
})

function appWith(deps: Partial<Parameters<typeof createWebhookRouter>[0]> = {}) {
  const recorded: unknown[] = []
  const ledger: PayoutLedger = {
    payout: async (id) =>
      id === TRANSFER ? { intentId: INTENT, destination: { iban: IBAN }, amount: AMOUNT } : null,
    record: async (entry) => void recorded.push(entry),
  }
  const app = express()
  // Deliberately no express.json ahead of it: the router holds the raw bytes itself.
  app.use("/webhooks", createWebhookRouter({ publicKey: PEM, ledger, now: () => NOW, ...deps }))
  return { app, recorded }
}

const post = (base: string, body: string, signature?: string) =>
  fetch(`${base}/webhooks/bridge`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(signature ? { "x-webhook-signature": signature } : {}),
    },
    body,
  })

describe("the webhook endpoint", () => {
  it("records the attestation for a transfer it knows", async () => {
    const { app, recorded } = appWith()
    await withServer(app, async (base) => {
      const body = event()
      const res = await post(base, body, sign(body))

      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ transferId: TRANSFER, attested: true })
      expect(recorded).toHaveLength(1)
      expect(recorded[0]).toMatchObject({ eventId: "ev_1", state: "awaiting_funds", reason: null })
    })
  })

  it("refuses an unsigned delivery before parsing it", async () => {
    const { app, recorded } = appWith()
    await withServer(app, async (base) => {
      expect((await post(base, event())).status).toBe(400)
      expect((await post(base, event(), "t=1,v0=nope")).status).toBe(400)
      expect(recorded).toHaveLength(0)
    })
  })

  // Bridge retries a non-2xx, so anything already handled has to answer 200 with a reason.
  it("answers 200 for an event it does not act on", async () => {
    const { app, recorded } = appWith()
    await withServer(app, async (base) => {
      const other = event({ event_category: "customer" })
      const unknown = event({}, { id: "tr_someone_else" })

      expect(await (await post(base, other, sign(other))).json()).toMatchObject({
        ignored: "not a transfer event",
      })
      expect(await (await post(base, unknown, sign(unknown))).json()).toMatchObject({
        ignored: "unknown transfer",
      })
      expect(recorded).toHaveLength(0)
    })
  })

  // A signed event that does not attest its own payout is a real disagreement, kept as evidence.
  it("records a signed event whose reference does not bind, rather than dropping it", async () => {
    const { app, recorded } = appWith()
    await withServer(app, async (base) => {
      const body = event(
        {},
        { client_reference_id: payoutCommitment("intent-other", { iban: IBAN }) },
      )
      const res = await post(base, body, sign(body))

      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ attested: false })
      expect(recorded[0]).toMatchObject({ attestation: null })
      expect((recorded[0] as { reason: string }).reason).toMatch(/does not bind/)
    })
  })

  it("refuses everything when no key is configured", async () => {
    const { app } = appWith({ publicKey: null })
    await withServer(app, async (base) => {
      const body = event()
      expect((await post(base, body, sign(body))).status).toBe(503)
    })
  })
})
