/**
 * The payout circuit and this service, on the same vectors.
 *
 * `packages/contracts/circuits/payoutAttest` proves in Noir what `verifyAttestation` checks here in
 * TypeScript. Two sides that pack the same string into different slots produce two numbers the
 * escrow reports as a proof mismatch and nothing else, so the agreement is asserted rather than
 * assumed: the fixtures below were generated from these very functions, and this suite is what
 * fails when one side moves.
 *
 * `out/compactPublicInputs.json` is stronger than a restated constant — it holds the public inputs
 * of a proof the circuit really produced, so a case passing here is the circuit and the service
 * agreeing about one delivery.
 */

import { createVerify } from "node:crypto"
import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

import { packStringBound, toFieldHex, type FieldHex } from "../src/pay/fields.js"
import { packCode } from "../src/pay/payoutAttestation.js"
import {
  ADDRESS_MAX_LEN,
  bridgeKeyHash,
  depositAddressHash,
  ibanHash,
  payoutCommitment,
  verifyAttestation,
  webhookDigest,
} from "../src/pay/index.js"

const CIRCUIT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../contracts/circuits/payoutAttest",
)
const read = (path: string) => JSON.parse(readFileSync(resolve(CIRCUIT, path), "utf-8"))

const { expected, vectors } = read("test/vectors/out/index.json") as {
  expected: {
    intentId: string
    iban: string
    address: string
    transferId: string
    amount: string
    currency: string
    destinationMinor: string
    destinationCurrency: string
    sourceAmount: string
    stamp: number
    publicKeyPem: string
    ibanHash: FieldHex
    commitment: FieldHex
    depositAddressHash: FieldHex
    addressLength: number
    addressPacked: string[]
  }
  vectors: { name: string; signed: string; signatureHeader: string }[]
}
const proven = read("test/vectors/out/compactPublicInputs.json") as {
  proofFields: number
  vkeyFields: number
  publicInputs: FieldHex[]
}

const PEM = expected.publicKeyPem

const vector = (name: string) => {
  const found = vectors.find((v) => v.name === name)
  if (!found) throw new Error(`no vector named ${name}`)
  // The signed preimage is `{timestamp}.{body}`; the endpoint holds the body and the header.
  return { ...found, body: found.signed.slice(`${expected.stamp}.`.length) }
}

const signatureOf = (header: string) =>
  Buffer.from(header.slice(header.indexOf("v0=") + 3), "base64")

const field = (value: string): FieldHex => toFieldHex(BigInt(value))

describe("the payout circuit's fixtures", () => {
  it("hold the hashes this service computes today", () => {
    expect(expected.ibanHash).toBe(ibanHash(expected.iban))
    expect(expected.commitment).toBe(payoutCommitment(expected.intentId, { iban: expected.iban }))
    expect(expected.depositAddressHash).toBe(depositAddressHash(expected.address))
    expect(expected.addressLength).toBe(expected.address.length)
    expect(expected.addressPacked.map(field)).toEqual(
      packStringBound(expected.address.toLowerCase(), ADDRESS_MAX_LEN, "address")
        .slice(1)
        .map(toFieldHex),
    )
  })

  // The escrow reads the proof positionally, so the order is as load-bearing as the values.
  it("prove the layout the escrow reads, in order", () => {
    const [, iban, length, ...rest] = proven.publicInputs
    const [word0, word1, word2, addressHash, commitment, minor, currency] = rest
    const [sourceAmount, sourceCurrency, sourceRail] = rest.slice(7)

    expect(proven.publicInputs).toHaveLength(13)
    // The funding side, off the deposit instructions: the token's eighteen places, codes lowercased.
    expect(BigInt(sourceAmount!)).toBe(BigInt(expected.sourceAmount))
    expect(BigInt(sourceCurrency!)).toBe(packCode("usdc"))
    expect(BigInt(sourceRail!)).toBe(packCode("ethereum"))
    expect(iban).toBe(ibanHash(expected.iban))
    expect(BigInt(length!)).toBe(BigInt(expected.address.length))
    expect([word0, word1, word2].map((w) => field(w!))).toEqual(
      packStringBound(expected.address.toLowerCase(), ADDRESS_MAX_LEN, "address")
        .slice(1)
        .map(toFieldHex),
    )
    expect(addressHash).toBe(depositAddressHash(expected.address))
    expect(commitment).toBe(payoutCommitment(expected.intentId, { iban: expected.iban }))
    // The payee's side, as the invoice leaves would write it: two places, the code big-endian.
    expect(BigInt(minor!)).toBe(BigInt(expected.destinationMinor))
    expect(BigInt(currency!)).toBe(BigInt(expected.destinationCurrency))
    expect(BigInt(currency!)).toBe(0x455552n)
  })

  /**
   * A key is named by its own bytes on both sides, but not by the same bytes: the circuit hashes
   * the RSA modulus and Barrett parameter it verified under, because a PEM is not a thing a circuit
   * can see. `bridgeKeyHash` here folds the PEM text. The registry admits ROLE_PAYOUT by the value
   * the PROOF carries, so it is the first public input that has to be registered, never this one.
   */
  it("name the signing key by what the circuit can see, not by the PEM", () => {
    expect(proven.publicInputs[0]).not.toBe(bridgeKeyHash(PEM))
    expect(BigInt(proven.publicInputs[0]!)).toBeGreaterThan(0n)
  })

  it("carry a signature this service verifies over the same bytes", () => {
    for (const name of ["compact", "pretty", "rotated", "other_invoice", "two_addresses"]) {
      const { signed, signatureHeader } = vector(name)
      const verified = createVerify("RSA-SHA256")
        .update(webhookDigest(signed))
        .verify(PEM, signatureOf(signatureHeader))
      // The rotated vector is the same event under another key, which this one must not verify.
      expect(verified).toBe(name !== "rotated")
    }
  })
})

const attest = (name: string) => {
  const { body, signatureHeader } = vector(name)
  return verifyAttestation({
    webhook: { rawBody: body, signature: signatureHeader },
    bridgePublicKey: PEM,
    intentId: expected.intentId,
    destination: { iban: expected.iban },
    transferId: expected.transferId,
    amount: expected.amount,
    nowSeconds: expected.stamp,
  })
}

describe("the constraint set, on the circuit's own vectors", () => {
  it("attests the delivery the circuit proves, to the same values", () => {
    const attestation = attest("compact")

    expect(attestation.publicInputs.ibanHash).toBe(proven.publicInputs[1])
    expect(attestation.publicInputs.depositAddressHash).toBe(proven.publicInputs[6])
    expect(attestation.publicInputs.commitment).toBe(proven.publicInputs[7])
    expect(attestation.publicInputs.destinationMinor).toBe(proven.publicInputs[8])
    expect(attestation.publicInputs.destinationCurrency).toBe(proven.publicInputs[9])
    expect(attestation.publicInputs.depositAddress.toLowerCase()).toBe(
      expected.address.toLowerCase(),
    )
  })

  // The service parses JSON and the circuit scans bytes. Formatting must not separate them.
  it("attests a pretty-printed delivery the same way", () => {
    expect(attest("pretty").publicInputs).toEqual(attest("compact").publicInputs)
  })

  it("refuses a reference minted for another invoice, as the circuit does", () => {
    expect(() => attest("other_invoice")).toThrow(/does not bind/)
  })

  // The vector delivers an edited body under the signature the honest one earned.
  it("refuses a body edited after signing, as the circuit does", () => {
    expect(() => attest("swapped_address")).toThrow(/signature did not verify/)
  })

  /**
   * The one place the two sides part. A JSON parser reads the deposit address out of the object it
   * belongs to; the circuit reads bytes and requires the key to be the only one in the signed
   * event, because it has no cheap way to prove nesting. So a signed event carrying two addresses
   * is attested here and unprovable there. Refused is the safe direction, and it is loud - the
   * payment stops rather than moving to whichever address the scan happened to land on.
   */
  it("attests an event the circuit refuses for carrying two deposit addresses", () => {
    expect(attest("two_addresses").publicInputs.commitment).toBe(expected.commitment)
  })

  /** The same parting, one level down: a parser reads the payee's own object, whichever else exists. */
  it("attests an event the circuit refuses for carrying two destinations", () => {
    expect(attest("two_destinations").publicInputs.destinationMinor).toBe(proven.publicInputs[8])
  })

  it("reads a dollar payout at two places, as the circuit does", () => {
    const { body, signatureHeader } = vector("dollars")
    const dollars = verifyAttestation({
      webhook: { rawBody: body, signature: signatureHeader },
      bridgePublicKey: PEM,
      intentId: expected.intentId,
      destination: { iban: expected.iban },
      transferId: expected.transferId,
      amount: "10",
      nowSeconds: expected.stamp,
    })
    expect(BigInt(dollars.publicInputs.destinationMinor)).toBe(1000n)
    expect(BigInt(dollars.publicInputs.destinationCurrency)).toBe(0x555344n)
  })

  it("refuses a destination without an amount, as the circuit does", () => {
    expect(() => attest("no_destination_amount")).toThrow(/destination names no amount/)
  })

  it("attests what to send at the funding token's places, as the circuit does", () => {
    expect(attest("compact").publicInputs.sourceAmount).toBe(proven.publicInputs[10])
    expect(attest("compact").publicInputs.sourceCurrency).toBe(proven.publicInputs[11])
    expect(attest("compact").publicInputs.sourceRail).toBe(proven.publicInputs[12])
    expect(BigInt(attest("six_places").publicInputs.sourceAmount)).toBe(313_760_001_000_000_000_000n)
  })

  it("refuses deposit instructions without an address or an amount, as the circuit does", () => {
    expect(() => attest("address_outside_deposit")).toThrow(/no deposit address/)
    expect(() => attest("no_deposit_amount")).toThrow(/deposit instructions name no amount/)
  })

  /** The same parting as two addresses: a parser reads the transfer's own instructions. */
  it("attests an event the circuit refuses for carrying two sets of deposit instructions", () => {
    expect(attest("two_deposits").publicInputs.sourceAmount).toBe(proven.publicInputs[10])
  })
})
