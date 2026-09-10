/**
 * The stand-in delivery, against the reader that decides what is provable.
 *
 * The page signs a delivery and then proves over it, and those are separate modules: a body
 * assembled in the wrong field order, or an amount written at the wrong scale, has to be refused by
 * the reader rather than by the circuit a minute later. This is that seam, and the join over what it
 * read, without proving anything.
 */

import { describe, expect, it } from "vitest"

import {
  DueRefused,
  depositAddressHash,
  ibanHash,
  minorUnits,
  readDueWebhook,
  type DuePayoutWitness,
} from "../src/pay/dueWebhook"
import { join, type InvoiceSide } from "../src/pay/join"
import type { PayoutProof } from "../src/pay/payoutProof"
import { signStandInDelivery } from "../src/pay/standInDelivery"

const IBAN = "DE89370400440532013000"
const TOTAL = "101.95"

const deliver = async (amount = TOTAL, currency = "EUR") => {
  const delivery = await signStandInDelivery({ iban: IBAN, amount, currency })
  const witness = await readDueWebhook({
    webhook: { rawBody: delivery.rawBody, signature: delivery.signature },
    publicKeyPem: delivery.publicKeyPem,
    iban: IBAN,
  })
  return { delivery, witness }
}

/** The reader's fields in the shape the circuit publishes them, so the join runs on them. */
const asProof = (witness: DuePayoutWitness): PayoutProof => ({
  dueKeyHash: witness.publicInputs.dueKeyHash,
  ibanHash: witness.publicInputs.ibanHash,
  addressLength: witness.publicInputs.depositAddress.length,
  address: [],
  depositAddressHash: witness.publicInputs.depositAddressHash,
  amountMinor: witness.publicInputs.amountMinor,
  currency: witness.publicInputs.currency,
  executeMs: 0,
  proveMs: 0,
  verifyMs: 0,
})

const invoice: InvoiceSide = {
  ibanHash: ibanHash(IBAN),
  amountMinor: minorUnits(TOTAL),
  currency: "EUR",
}

describe("a delivery signed in the page", () => {
  it("is read back as the account, the amount and the currency the invoice named", async () => {
    const { delivery, witness } = await deliver()
    expect(witness.publicInputs.ibanHash).toBe(ibanHash(IBAN))
    expect(witness.publicInputs.amountMinor).toBe(10195n)
    expect(witness.publicInputs.currency).toBe("EUR")
    expect(witness.publicInputs.depositAddress).toBe(delivery.depositAddress)
    expect(witness.publicInputs.depositAddressHash).toBe(
      depositAddressHash(delivery.depositAddress),
    )
  })

  // Disposable per transfer is what makes the address a replay bound. Two invoices sharing one
  // would settle each other.
  it("names a fresh deposit address every time", async () => {
    const [first, second] = await Promise.all([deliver(), deliver()])
    expect(first.delivery.depositAddress).not.toBe(second.delivery.depositAddress)
  })

  // The key is minted per call and never leaves the page, so no two deliveries name one signer.
  it("names its own key, which is this browser's and not a provider's", async () => {
    const [first, second] = await Promise.all([deliver(), deliver()])
    expect(first.witness.publicInputs.dueKeyHash).not.toBe(second.witness.publicInputs.dueKeyHash)
  })

  it("joins to the invoice on all three values", async () => {
    const { witness } = await deliver()
    expect(join(invoice, asProof(witness))).toEqual({ agrees: true })
  })

  it("is named by the join when it pays the right account the wrong figure", async () => {
    const { witness } = await deliver("1.00")
    expect(join(invoice, asProof(witness))).toMatchObject({
      agrees: false,
      on: "amount",
      invoice: "10195",
      payout: "100",
    })
  })

  it("is refused outright once a byte of the signed body moves", async () => {
    const delivery = await signStandInDelivery({ iban: IBAN, amount: TOTAL, currency: "EUR" })
    await expect(
      readDueWebhook({
        webhook: {
          rawBody: delivery.rawBody.replace('"101.95"', '"999.95"'),
          signature: delivery.signature,
        },
        publicKeyPem: delivery.publicKeyPem,
        iban: IBAN,
      }),
    ).rejects.toThrow(DueRefused)
  })
})
