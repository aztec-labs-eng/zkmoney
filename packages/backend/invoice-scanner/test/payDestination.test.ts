/**
 * The destination circuit and this service, on one corpus.
 *
 * `packages/contracts/circuits/libs/destination` reads the payout account out of the signed bytes
 * the way `payoutInBody` reads it here, and hashes it the way `payoutAttestation` hashes it here.
 * Two sides that pack one account into different slots produce two numbers the escrow reports as a
 * proof mismatch and nothing else, so both halves are pinned rather than assumed.
 *
 * The bodies below are the ones `invoice_destination`'s own tests replay, and the hashes are the
 * constants those tests assert against. A change on either side moves one of them, and this suite
 * is what fails.
 */

import { describe, expect, it } from "vitest"

import {
  destinationHash,
  ibanHash,
  payoutCommitment,
  payoutDestinationHash,
  payoutInBody,
  ukAccountHash,
} from "../src/pay/index.js"
import { packStringBound, toFieldHex } from "../src/pay/fields.js"

/** `GB_HASH` in the circuit's `tests.nr`. */
const GB = "0x0cdb71961b3d82f7c9f928bbdb583c3da1a655c86cf7d6441dbea4d6ca7ff70d"
/** `DE_HASH`. */
const DE = "0x25e702fbabdc50820331db210dec66c390a1cc68aef59ac9164517b053cb4945"
/** `UK_HASH`, over `{ accountNumber: "12345678", sortCode: "20-00-00" }`. */
const UK = "0x2824983a57f291ba1500a04e02ad191f7d690455a5574336be04ad2e1913f148"

const read = (body: string) => {
  const hints = payoutInBody(body)
  return hints ? destinationHash(hints) : null
}

describe("the hashes the invoice circuit publishes", () => {
  it("are the ones its own vectors pin", () => {
    expect(ibanHash("GB33BUKB20201555555555")).toBe(GB)
    expect(ibanHash("DE89370400440532013000")).toBe(DE)
    expect(ukAccountHash({ accountNumber: "12345678", sortCode: "20-00-00" })).toBe(UK)
  })

  /** The circuit packs each half into one field, which is what its `pack_le` produces. */
  it("pack a UK pair as the circuit packs it", () => {
    const [accountLength, account] = packStringBound("12345678", 8, "account number")
    const [sortLength, sort] = packStringBound("20-00-00", 8, "sort code")
    expect(accountLength).toBe(8n)
    expect(sortLength).toBe(8n)
    expect(toFieldHex(account!)).toBe(toFieldHex(0x3837363534333231n))
    expect(toFieldHex(sort!)).toBe(toFieldHex(0x30302d30302d3032n))
  })

  /** A pair can never be read as an IBAN by a payout proof that only knows how to attest one. */
  it("give a UK pair its own tag", () => {
    expect(ukAccountHash({ accountNumber: "12345678", sortCode: "20-00-00" })).not.toBe(GB)
  })
})

describe("the reference reads what the circuit reads", () => {
  it("takes an IBAN under its label, however it is spaced or cased", () => {
    expect(read("Please pay\r\nIBAN: GB33BUKB20201555555555\r\nThank you\r\n")).toBe(GB)
    expect(read("Account Number: gb33 bukb 2020 1555 5555 55\r\n")).toBe(GB)
    expect(read("iban = GB33-BUKB-2020-1555-5555-55\r\n")).toBe(GB)
  })

  it("refuses a label answered twice with different accounts", () => {
    expect(read("IBAN: GB33BUKB20201555555555\r\nIBAN: DE89370400440532013000\r\n")).toBe(null)
  })

  it("takes a repeated remittance block as one answer", () => {
    expect(read("IBAN: GB33BUKB20201555555555\r\nBank IBAN: GB33 BUKB 2020 1555 5555 55\r\n")).toBe(
      GB,
    )
  })

  it("refuses an account the check digits do not hold", () => {
    expect(read("IBAN: GB34BUKB20201555555555\r\n")).toBe(null)
  })

  it("refuses an account no label introduces", () => {
    expect(read("Transfer to GB33BUKB20201555555555 by Friday please.\r\n")).toBe(null)
    expect(read("Our IBAN is printed overleaf. Sort code follows.\r\n")).toBe(null)
  })

  it("takes a UK pair, and refuses half of one", () => {
    expect(read("Sort code 20-00-00\r\nAccount number 12345678\r\n")).toBe(UK)
    expect(read("Sort code: 20-00-00\r\n")).toBe(null)
    expect(read("Sort code: 20-00-00\r\nAccount number: 123456789\r\n")).toBe(null)
  })

  it("pads a short account number the way the banks pad it", () => {
    expect(read("Sort code: 20-00-00\r\nAccount number: 345678\r\n")).toBe(
      read("Sort code: 20-00-00\r\nAccount number: 00345678\r\n"),
    )
  })

  it("takes the IBAN when a body prints both", () => {
    expect(
      read("IBAN: GB33BUKB20201555555555\r\nSort code: 20-00-00\r\nAccount no: 12345678\r\n"),
    ).toBe(GB)
  })
})

describe("the commitment binds whichever rail named the account", () => {
  const UK_ACCOUNT = { accountNumber: "12345678", sortCode: "20-00-00" }

  /** The escrow compares the invoice proof's hash with the payout proof's, so one rule or nothing. */
  it("hashes a destination the way the invoice circuit publishes it", () => {
    expect(payoutDestinationHash({ iban: "GB33BUKB20201555555555" })).toBe(GB)
    expect(payoutDestinationHash({ ukAccount: UK_ACCOUNT })).toBe(UK)
    expect(read("Account Number: 12345678\r\nSort Code: 20-00-00\r\n")).toBe(
      payoutDestinationHash({ ukAccount: UK_ACCOUNT }),
    )
  })

  it("gives a UK pair a different reference from an IBAN under the same intent", () => {
    expect(payoutCommitment("intent-1", { ukAccount: UK_ACCOUNT })).not.toBe(
      payoutCommitment("intent-1", { iban: "GB33BUKB20201555555555" }),
    )
  })

  it("gives one destination a different reference under each intent", () => {
    expect(payoutCommitment("intent-1", { ukAccount: UK_ACCOUNT })).not.toBe(
      payoutCommitment("intent-2", { ukAccount: UK_ACCOUNT }),
    )
  })
})
