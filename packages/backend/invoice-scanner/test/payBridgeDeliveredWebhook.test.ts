/**
 * The verifier against bytes Bridge really signed.
 *
 * Every other test here signs its own fixture, so a verifier and a signer that share a wrong idea
 * of the scheme agree with each other and pass. These deliveries were captured from the Bridge
 * sandbox with their `X-Webhook-Signature` headers, and no private key exists on this side to
 * re-sign them: the only way they verify is if the scheme is the one Bridge implements.
 *
 * Bridge signs the SHA-256 of `"{timestamp}.{body}"` as a message in its own right, so SHA-256
 * runs twice. A verifier that hashes once refuses all three of these.
 */

import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

import { payoutCommitment, verifyWebhook, WEBHOOK_SIGNATURE_HEADER } from "../src/pay/index.js"

interface Delivery {
  eventId: string
  eventType: string
  transferId: string
  clientReferenceId: string
  depositAddress: string
  signature: string
  rawBody: string
}

const fixture = JSON.parse(
  readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), "fixtures/bridge/deliveredEvents.json"),
    "utf8",
  ),
) as {
  publicKeyPem: string
  signatureHeaderName: string
  intentId: string
  iban: string
  deliveries: Delivery[]
}

/** The delivery's own stamp, so the age check does not turn this into a clock test. */
const stampSeconds = (signature: string) => Number(/t=(\d+)/.exec(signature)![1]) / 1000

describe("a webhook Bridge signed", () => {
  it("verifies under the endpoint's public key", () => {
    expect(fixture.deliveries.length).toBeGreaterThan(0)
    for (const delivery of fixture.deliveries) {
      expect(
        verifyWebhook({
          rawBody: delivery.rawBody,
          header: delivery.signature,
          publicKey: fixture.publicKeyPem,
          nowSeconds: stampSeconds(delivery.signature),
        }),
        delivery.eventId,
      ).toBe(true)
    }
  })

  it("does not verify once a byte of the body moves", () => {
    for (const delivery of fixture.deliveries) {
      const nudged = delivery.rawBody.replace('"amount"', '"amounT"')
      expect(nudged).not.toBe(delivery.rawBody)
      expect(
        verifyWebhook({
          rawBody: nudged,
          header: delivery.signature,
          publicKey: fixture.publicKeyPem,
          nowSeconds: stampSeconds(delivery.signature),
        }),
      ).toBe(false)
    }
  })

  it("does not verify under a different timestamp", () => {
    const delivery = fixture.deliveries[0]!
    const header = delivery.signature.replace(/t=\d+/, (t) => `t=${Number(t.slice(2)) + 1}`)
    expect(
      verifyWebhook({
        rawBody: delivery.rawBody,
        header,
        publicKey: fixture.publicKeyPem,
        nowSeconds: stampSeconds(header),
      }),
    ).toBe(false)
  })

  it("carries the commitment this service put on the transfer", () => {
    const bound = fixture.deliveries.find(
      (d) => d.clientReferenceId === payoutCommitment(fixture.intentId, { iban: fixture.iban }),
    )
    expect(bound, "no delivery carries the commitment").toBeDefined()
    expect(bound!.rawBody).toContain(bound!.clientReferenceId)
    expect(bound!.rawBody).toContain(bound!.depositAddress)
  })

  it("names the header this service reads", () => {
    expect(fixture.signatureHeaderName.toLowerCase()).toBe(WEBHOOK_SIGNATURE_HEADER)
  })
})
