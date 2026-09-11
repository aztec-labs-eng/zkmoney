/**
 * The stand-in delivery, against the reader that decides what is provable.
 *
 * The page signs a delivery and then proves over it, and those are separate modules: a body with
 * the reference under the wrong key, or a signature over the wrong digest, has to be refused by the
 * reader rather than by the circuit a minute later. This is that seam, and the join over what it
 * read, without proving anything.
 */

import { describe, expect, it } from "vitest"

import {
  BridgeRefused,
  depositAddressHash,
  ibanHash,
  payoutCommitment,
  readBridgeWebhook,
  type BridgePayoutWitness,
  type PayoutDestination,
} from "../src/pay/bridgeWebhook"
import { fieldToHex } from "../src/pay/fields"
import { join, type InvoiceSide } from "../src/pay/join"
import type { PayoutStatement } from "../src/pay/payoutProof"
import { signStandInDelivery } from "../src/pay/standInDelivery"

const IBAN = "DE89370400440532013000"
const INTENT = "standin-test"
const TOTAL = "101.95"

const deliver = async (
  destination: PayoutDestination = { iban: IBAN },
  intentId = INTENT,
  currency = "EUR",
) => {
  const delivery = await signStandInDelivery({ intentId, destination, amount: TOTAL, currency })
  const witness = await readBridgeWebhook({
    webhook: { rawBody: delivery.rawBody, signature: delivery.signature },
    publicKeyPem: delivery.publicKeyPem,
    intentId,
    destination,
  })
  return { delivery, witness }
}

/** The reader's fields in the shape the circuit publishes them, so the join runs on them. */
const asProof = (witness: BridgePayoutWitness): PayoutStatement => ({
  bridgeKeyHash: 0n,
  ibanHash: witness.publicInputs.ibanHash,
  addressLength: witness.publicInputs.depositAddress.length,
  address: [],
  depositAddressHash: witness.publicInputs.depositAddressHash,
  commitment: witness.publicInputs.commitment,
  destinationMinor: witness.publicInputs.destinationMinor,
  destinationCurrency: witness.publicInputs.destinationCurrency,
  sourceAmount: witness.publicInputs.sourceAmount,
  sourceCurrency: witness.publicInputs.sourceCurrency,
  sourceRail: witness.publicInputs.sourceRail,
})

const invoice: InvoiceSide = {
  ibanHash: ibanHash(IBAN),
  commitment: payoutCommitment(INTENT, { iban: IBAN }),
  minorUnits: 10195n,
  currency: "EUR",
}

describe("a delivery signed in the page", () => {
  it("is a transfer.created event carrying the commitment beside the deposit address", async () => {
    const { delivery, witness } = await deliver()
    const event = JSON.parse(delivery.rawBody) as {
      event_category: string
      event_type: string
      event_object: {
        id: string
        amount: string
        currency: string
        client_reference_id: string
        destination: { payment_rail: string; currency: string }
        source_deposit_instructions: { to_address: string; currency: string }
      }
    }
    expect(event.event_category).toBe("transfer")
    expect(event.event_type).toBe("transfer.created")
    expect(event.event_object.id).toBe(delivery.transferId)
    expect(event.event_object.amount).toBe(TOTAL)
    expect(event.event_object.currency).toBe("eur")
    expect(event.event_object.destination).toEqual(
      expect.objectContaining({ payment_rail: "sepa", currency: "eur" }),
    )
    expect(event.event_object.client_reference_id).toBe(fieldToHex(invoice.commitment))
    expect(event.event_object.source_deposit_instructions.to_address).toBe(delivery.depositAddress)

    expect(witness.publicInputs.ibanHash).toBe(ibanHash(IBAN))
    expect(witness.publicInputs.commitment).toBe(invoice.commitment)
    expect(witness.publicInputs.depositAddress).toBe(delivery.depositAddress)
    expect(witness.publicInputs.depositAddressHash).toBe(
      depositAddressHash(delivery.depositAddress),
    )
    expect(witness.publicInputs.destinationMinor).toBe(10195n)
    expect(witness.publicInputs.destinationCurrency).toBe("EUR")
    expect(witness.signed.preimage).toBe(
      `${delivery.signature.slice(2, delivery.signature.indexOf(","))}.${delivery.rawBody}`,
    )
  })

  it("pays a UK pair over Faster Payments", async () => {
    const pair = { ukAccount: { accountNumber: "12345678", sortCode: "20-00-00" } }
    const { delivery, witness } = await deliver(pair, INTENT, "GBP")
    expect(delivery.rawBody).toContain('"payment_rail":"faster_payments"')
    expect(witness.publicInputs.commitment).toBe(payoutCommitment(INTENT, pair))
  })

  // Fresh per transfer is what makes the address a replay bound. Two invoices sharing one would
  // settle each other.
  it("names a fresh deposit address and a fresh key every time", async () => {
    const [first, second] = await Promise.all([deliver(), deliver()])
    expect(first.delivery.depositAddress).not.toBe(second.delivery.depositAddress)
    expect(first.delivery.transferId).not.toBe(second.delivery.transferId)
    expect(first.delivery.publicKeyPem).not.toBe(second.delivery.publicKeyPem)
  })

  it("joins to the invoice on the account, the reference, the amount and the currency", async () => {
    const { witness } = await deliver()
    expect(join(invoice, asProof(witness))).toEqual({ agrees: true })
  })

  it("is named by the join when it pays another figure", async () => {
    const { witness } = await deliver()
    expect(join({ ...invoice, minorUnits: 10000n }, asProof(witness))).toMatchObject({
      agrees: false,
      on: "amount",
    })
  })

  it("is named by the join when it was minted for another intent", async () => {
    const { witness } = await deliver({ iban: IBAN }, "another-intent")
    expect(join(invoice, asProof(witness))).toMatchObject({ agrees: false, on: "reference" })
  })

  it("is refused outright once a byte of the signed body moves", async () => {
    const delivery = await signStandInDelivery({
      intentId: INTENT,
      destination: { iban: IBAN },
      amount: TOTAL,
      currency: "EUR",
    })
    await expect(
      readBridgeWebhook({
        webhook: {
          rawBody: delivery.rawBody.replace('"101.95"', '"999.95"'),
          signature: delivery.signature,
        },
        publicKeyPem: delivery.publicKeyPem,
        intentId: INTENT,
        destination: { iban: IBAN },
      }),
    ).rejects.toThrow(BridgeRefused)
  })
})
