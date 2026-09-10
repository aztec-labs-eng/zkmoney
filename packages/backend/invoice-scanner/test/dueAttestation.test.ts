/**
 * The DUE payout circuit and this service, on the same vectors.
 *
 * `packages/contracts/circuits/duePayoutAttest` proves in Noir what `verifyDueAttestation` checks
 * here in TypeScript. Two sides that read a different value out of the same signed bytes, or pack
 * the same string into different slots, produce two numbers the escrow reports as a proof mismatch
 * and nothing else, so the agreement is asserted rather than assumed.
 *
 * `out/circuitPublicInputs.json` is stronger than a restated constant: it holds the outputs of a
 * real `nargo execute` over the same signed body, so a case passing here is the circuit and the
 * service agreeing about one delivery.
 */

import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

import { toFieldHex, type FieldHex } from "../src/pay/fields.js"
import { depositAddressHash, ibanHash } from "../src/pay/payoutAttestation.js"
import {
  ADDRESS_KEY,
  BODY_MAX_LEN,
  DueAttestationRefused,
  checkDueTransfer,
  dueKeyHash,
  packedDepositAddress,
  verifyDueAttestation,
  verifyDueWebhook,
} from "../src/pay/dueAttestation.js"

const CIRCUIT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../contracts/circuits/duePayoutAttest",
)
const read = (path: string) => JSON.parse(readFileSync(resolve(CIRCUIT, path), "utf-8"))

const { expected, vectors } = read("test/vectors/out/index.json") as {
  expected: {
    iban: string
    address: string
    transferId: string
    amount: string
    bodyLength: number
    publicKeyPem: string
    rotatedKeyPem: string
    dueKeyHash: FieldHex
    ibanHash: FieldHex
    depositAddressHash: FieldHex
    addressLength: string
    addressPacked: FieldHex[]
    publicInputs: Record<string, string>
  }
  vectors: { name: string; body: string; signature: string }[]
}
const proven = read("test/vectors/out/circuitPublicInputs.json") as {
  dueKeyHash: FieldHex
  ibanHash: FieldHex
  addressLength: number
  addressPacked: FieldHex[]
  depositAddressHash: FieldHex
}

const PEM = expected.publicKeyPem

const vector = (name: string) => {
  const found = vectors.find((v) => v.name === name)
  if (!found) throw new Error(`no vector named ${name}`)
  return found
}

const attest = (name: string, over: { iban?: string; key?: string } = {}) => {
  const { body, signature } = vector(name)
  return verifyDueAttestation({
    webhook: { rawBody: body, signature },
    duePublicKey: over.key ?? PEM,
    iban: over.iban ?? expected.iban,
  })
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

describe("the DUE circuit's fixtures", () => {
  it("hold the hashes this service computes today", () => {
    expect(expected.ibanHash).toBe(ibanHash(expected.iban))
    expect(expected.depositAddressHash).toBe(depositAddressHash(expected.address))
    expect(expected.dueKeyHash).toBe(dueKeyHash(PEM))
    expect(Number(expected.addressLength)).toBe(expected.address.length)
    expect(expected.addressPacked).toEqual(
      packedDepositAddress(expected.address).slice(1).map(toFieldHex),
    )
  })

  it("sit inside the length the circuit proves over", () => {
    expect(expected.bodyLength).toBeLessThanOrEqual(BODY_MAX_LEN)
  })
})

describe("the circuit and the service", () => {
  // The escrow reads the proof positionally, so the order is as load-bearing as the values.
  it("agree about every public input, on a body the circuit really ran", () => {
    const { publicInputs } = attest("valid")

    expect(proven.dueKeyHash).toBe(publicInputs.dueKeyHash)
    expect(proven.ibanHash).toBe(publicInputs.ibanHash)
    expect(proven.depositAddressHash).toBe(publicInputs.depositAddressHash)
    expect(proven.addressLength).toBe(publicInputs.depositAddress.length)
    expect(proven.addressPacked).toEqual(
      packedDepositAddress(publicInputs.depositAddress).slice(1).map(toFieldHex),
    )
  })

  it("expose the IBAN the invoice proof has to match", () => {
    expect(attest("valid").publicInputs.ibanHash).toBe(ibanHash(expected.iban))
  })

  it("expose the address the escrow pins its recipient to", () => {
    expect(attest("valid").publicInputs.depositAddress).toBe(expected.address)
  })
})

describe("a DUE webhook signature", () => {
  it("verifies over the raw body, with no timestamp in the preimage", () => {
    const { body, signature } = vector("valid")
    expect(verifyDueWebhook({ rawBody: body, header: signature, publicKey: PEM })).toBe(true)
  })

  it("does not verify once a byte of the body moves", () => {
    const { signature } = vector("valid")
    const { body } = vector("tampered body")
    expect(verifyDueWebhook({ rawBody: body, header: signature, publicKey: PEM })).toBe(false)
    expect(refusalOf(() => attest("tampered body"))).toBe("webhook signature did not verify")
  })

  it("does not verify under another endpoint's key", () => {
    expect(refusalOf(() => attest("valid", { key: expected.rotatedKeyPem }))).toBe(
      "webhook signature did not verify",
    )
  })

  it("names a rotated key differently, so the registry admits one and not the other", () => {
    expect(dueKeyHash(expected.rotatedKeyPem)).not.toBe(dueKeyHash(PEM))
    // The rotated vector is genuinely signed - it is the admission that refuses it, not the maths.
    const { body, signature } = vector("signed by a rotated key")
    expect(
      verifyDueWebhook({ rawBody: body, header: signature, publicKey: expected.rotatedKeyPem }),
    ).toBe(true)
  })

  it("refuses a header that is not 64 bytes of hex", () => {
    const { body } = vector("valid")
    for (const header of [undefined, "", "zz", "00".repeat(63), "00".repeat(65)]) {
      expect(verifyDueWebhook({ rawBody: body, header, publicKey: PEM })).toBe(false)
    }
  })
})

describe("reading a field out of the signed bytes", () => {
  it("refuses a body carrying two IBANs rather than choosing one", () => {
    expect(refusalOf(() => attest("two IBANs"))).toBe("webhook carries more than one IBAN")
  })

  it("refuses a transfer with no deposit address to pin", () => {
    expect(refusalOf(() => attest("no deposit address"))).toBe("webhook carries no deposit address")
  })

  it("reads the deposit address past the payer's own wallet", () => {
    // A crypto-funded transfer answers `"address":"` twice and the path once, which is the whole
    // reason the path exists: the first answer is the payer's wallet.
    const { body } = vector("valid")
    expect(body.split(ADDRESS_KEY).length - 1).toBe(2)
    expect(attest("valid").publicInputs.depositAddress).toBe(expected.address)
  })

  it("refuses an address DUE keeps rather than issues per transfer", () => {
    // Nullifying a treasury address would burn the account instead of the transfer.
    expect(refusalOf(() => attest("an address DUE keeps"))).toBe(
      "webhook funds no disposable account",
    )
  })

  it("refuses an IBAN that is not the one the invoice named", () => {
    expect(refusalOf(() => attest("valid", { iban: "FR1420041010050500013M02606" }))).toBe(
      "webhook names another account",
    )
  })

  it("reads the IBAN out of the body rather than trusting the caller's spelling", () => {
    // DUE signed the IBAN, so case is the only freedom the caller has here.
    expect(attest("valid", { iban: expected.iban.toLowerCase() }).publicInputs.ibanHash).toBe(
      ibanHash(expected.iban),
    )
  })

  it("refuses a body over the length the circuit proves", () => {
    const { signature } = vector("valid")
    expect(
      refusalOf(() =>
        verifyDueAttestation({
          webhook: { rawBody: "x".repeat(BODY_MAX_LEN + 1), signature },
          duePublicKey: PEM,
          iban: expected.iban,
        }),
      ),
    ).toBe("webhook is over the provable length")
  })
})

describe("what the circuit cannot prove", () => {
  // `"amount"` and `"id"` occur more than once in a DUE event, so no uniqueness rule reads them.
  it("leaves the amount and the transfer id to the service", () => {
    const attestation = attest("valid")
    expect(attestation.publicInputs).not.toHaveProperty("transferId")
    expect(attestation.publicInputs).not.toHaveProperty("amount")

    expect(
      checkDueTransfer(attestation, {
        transferId: expected.transferId,
        amount: expected.amount,
      }),
    ).toBe(true)
    expect(
      checkDueTransfer(attestation, { transferId: "tf_someone_else", amount: expected.amount }),
    ).toBe(false)
    expect(
      checkDueTransfer(attestation, { transferId: expected.transferId, amount: "9999.00" }),
    ).toBe(false)
  })

  it("reports the recipient id without ever matching on it", () => {
    // DUE signs the IBAN, so the recipient id is triage and nothing more.
    expect(attest("valid").metadata.recipientId).toBe("rcp_QWERTY98765")
  })
})
