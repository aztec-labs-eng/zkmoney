/**
 * A `transfer.status_changed` event DUE really delivered, run through the code that will read it.
 *
 * `dueAttestation.test.ts` proves the circuit and the service agree. It cannot prove either one is
 * reading the shape DUE actually sends, because its vectors are ours: we chose the field names, the
 * key order and the envelope. This file closes that gap with bytes we did not write. The bodies and
 * the `X-Webhook-Signature` values in `fixtures/due/deliveredEvents.json` were captured from the
 * DUE sandbox by pointing a webhook endpoint at an HTTP echo and reading the echo back out of
 * `GET /v1/webhook_endpoints/{id}/events`, which records the response a delivery got.
 *
 * The load-bearing thing it settles: DUE's published example event omits `transferInstructions`,
 * and the whole payout design needs it, because that is where the funding address lives. It is
 * there. The design holds. Two constants around it do not yet fit real traffic, and the cases at
 * the bottom pin both so they cannot be forgotten.
 */

import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

import { ibanHash } from "../src/pay/payoutAttestation.js"
import {
  ADDRESS_KEY,
  BODY_MAX_LEN,
  DISPOSABLE_ACCOUNT,
  DUE_SIGNATURE_HEADER,
  DueAttestationRefused,
  IBAN_KEY,
  TRANSFER_EVENT,
  dueKeyHash,
  verifyDueAttestation,
  verifyDueWebhook,
} from "../src/pay/dueAttestation.js"

interface Delivery {
  eventId: string
  status: string
  signature: string
  rawBody: string
  /** Set on the second delivery of an event that DUE re-sent on request. */
  retryOf?: string
}

/** The REST form of a transfer funded by crypto. A delivered event's `data` is this minus `breakdown`. */
interface CryptoTransfer {
  id: string
  source: { rail: string; details?: { address?: string } }
  destination: { label: string; details?: { IBAN?: string } }
  transferInstructions: { kind: string; details?: { address?: string } }
  breakdown?: unknown
}

const captured = JSON.parse(
  readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), "fixtures/due/deliveredEvents.json"),
    "utf-8",
  ),
) as {
  signatureHeaderName: string
  publicKeyPem: string
  otherEndpointPublicKeyPem: string
  recipientIban: string
  transferId: string
  deliveries: Delivery[]
  cryptoTransfers: CryptoTransfer[]
}

const PEM = captured.publicKeyPem
const occurrences = (body: string, key: string) => body.split(key).length - 1
const settled = captured.deliveries.find((d) => !d.retryOf && d.status === "payment_processed")!
const resent = captured.deliveries.find((d) => d.retryOf === settled.eventId)!

/** The crypto transfer whose payee name is a length a real supplier plausibly has. */
const funded = captured.cryptoTransfers.reduce((a, b) =>
  b.destination.label.length > a.destination.label.length ? b : a,
)

/**
 * What DUE would sign for a transfer, measured rather than guessed: the envelope cost comes from a
 * real delivery, and `breakdown` is dropped because no delivered event carries it.
 */
function deliveredBodyBytes(transfer: CryptoTransfer): number {
  const { breakdown: _dropped, ...data } = transfer
  const envelope = Buffer.byteLength(settled.rawBody, "utf8")
  const carried = Buffer.byteLength(JSON.stringify(JSON.parse(settled.rawBody).data), "utf8")
  return envelope - carried + Buffer.byteLength(JSON.stringify(data), "utf8")
}

const refusalOf = (fn: () => unknown) => {
  try {
    fn()
  } catch (error) {
    if (error instanceof DueAttestationRefused) return error.refusal
    throw error
  }
  throw new Error("expected a refusal")
}

describe("a webhook DUE really sent", () => {
  it("verifies under the key its endpoint was registered with", () => {
    for (const delivery of captured.deliveries) {
      expect(
        verifyDueWebhook({ rawBody: delivery.rawBody, header: delivery.signature, publicKey: PEM }),
      ).toBe(true)
    }
  })

  it("stops verifying once a byte of the delivered body moves", () => {
    const moved = settled.rawBody.replace(captured.recipientIban, "FR1420041010050500013M02606")
    expect(moved).not.toBe(settled.rawBody)
    expect(verifyDueWebhook({ rawBody: moved, header: settled.signature, publicKey: PEM })).toBe(
      false,
    )
  })

  it("does not verify under another live endpoint's key", () => {
    const other = captured.otherEndpointPublicKeyPem
    expect(dueKeyHash(other)).not.toBe(dueKeyHash(PEM))
    expect(
      verifyDueWebhook({ rawBody: settled.rawBody, header: settled.signature, publicKey: other }),
    ).toBe(false)
  })

  it("re-signs a re-sent event rather than repeating the first delivery's bytes", () => {
    // DUE's docs say a retry sends the same payload signed the same way. It refreshes attemptedAt,
    // so the bytes and the signature both move and the retry is its own signed statement.
    expect(resent.rawBody).not.toBe(settled.rawBody)
    expect(resent.signature).not.toBe(settled.signature)
    expect(JSON.parse(resent.rawBody).attemptedAt).not.toBe(JSON.parse(settled.rawBody).attemptedAt)
    expect(JSON.parse(resent.rawBody).data).toEqual(JSON.parse(settled.rawBody).data)
  })

  it("signs with the header and the event name the service expects", () => {
    expect(captured.signatureHeaderName.toLowerCase()).toBe(DUE_SIGNATURE_HEADER)
    for (const delivery of captured.deliveries) {
      expect(JSON.parse(delivery.rawBody).type).toBe(TRANSFER_EVENT)
    }
  })
})

describe("what the delivered body carries", () => {
  // DUE's documented example event has no transferInstructions. Every delivery does.
  it("includes transferInstructions, which is where a funding address lives", () => {
    for (const delivery of captured.deliveries) {
      expect(JSON.parse(delivery.rawBody).data.transferInstructions).toBeDefined()
    }
  })

  it("names the IBAN once, so the uniqueness rule reads the payee's account", () => {
    const body = settled.rawBody
    expect(occurrences(body, IBAN_KEY)).toBe(1)
    const start = body.indexOf(IBAN_KEY) + IBAN_KEY.length
    const signedIban = body.slice(start, body.indexOf('"', start))
    expect(signedIban).toBe(captured.recipientIban)
    expect(ibanHash(signedIban)).toBe(ibanHash(captured.recipientIban))
  })

  it("names the amount and the transfer id more than once, so neither is provable", () => {
    expect(occurrences(settled.rawBody, '"amount":"')).toBeGreaterThan(1)
    expect(occurrences(settled.rawBody, '"id":"')).toBeGreaterThan(1)
  })

  it("puts the funding address under transferInstructions once one is issued", () => {
    const body = JSON.stringify({ type: TRANSFER_EVENT, data: funded })
    expect(funded.transferInstructions.kind).toBe(DISPOSABLE_ACCOUNT)
    expect(funded.transferInstructions.details?.address).toMatch(/^0x[0-9a-fA-F]{40}$/)
    // The payee's account is still the only IBAN, so the uniqueness rule still reads it.
    expect(occurrences(body, IBAN_KEY)).toBe(1)
    expect(funded.destination.details?.IBAN).toMatch(/^[0-9A-Z]{15,34}$/)
  })
})

describe("where real traffic does not fit the constants", () => {
  // Both cases fail the moment someone widens the bound or narrows the key, which is the point.
  it("runs past the length the circuit proves over", () => {
    expect(Buffer.byteLength(settled.rawBody, "utf8")).toBeGreaterThan(BODY_MAX_LEN)
    expect(
      refusalOf(() =>
        verifyDueAttestation({
          webhook: { rawBody: settled.rawBody, signature: settled.signature },
          duePublicKey: PEM,
          iban: captured.recipientIban,
        }),
      ),
    ).toBe("webhook is over the provable length")
  })

  it("runs past it on the crypto path too, once the payee has a full company name", () => {
    expect(deliveredBodyBytes(funded)).toBeGreaterThan(BODY_MAX_LEN)
  })

  it("carries a second address key, so the key alone cannot pick the funding one", () => {
    // The sender wallet sits at source.details.address, the funding address at
    // transferInstructions.details.address. Both match ADDRESS_KEY, so the scan refuses.
    const body = JSON.stringify({ type: TRANSFER_EVENT, data: funded })
    expect(funded.source.details?.address).toMatch(/^0x[0-9a-fA-F]{40}$/)
    expect(occurrences(body, ADDRESS_KEY)).toBe(2)
    expect(funded.source.details?.address).not.toBe(funded.transferInstructions.details?.address)
  })
})
