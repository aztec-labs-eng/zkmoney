/**
 * The browser's copy of the DUE payout rule, against a circuit run and against real deliveries.
 *
 * Two things are being pinned. The first is agreement: `circuitPublicInputs.json` holds the output
 * of a real `nargo execute`, so a case that matches it is this file and the circuit reading the
 * same bytes the same way. The second is that the bytes are DUE's - the deliveries in
 * `deliveredEvents.json` were captured from the sandbox, signatures included, and nothing here
 * chose their field names or their key order.
 */

import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

import { fieldToHex } from "./fields"
import {
  BODY_MAX_LEN,
  DueRefused,
  dueKeyHash,
  pollDueWebhook,
  readDueFields,
  readDueWebhook,
  verifyDueWebhook,
  type SignedDueWebhook,
} from "./dueWebhook"

const HERE = dirname(fileURLToPath(import.meta.url))
const read = (path: string) => JSON.parse(readFileSync(resolve(HERE, path), "utf-8"))

const CIRCUIT = "../../../contracts/circuits/duePayoutAttest/test/vectors/out"
const { expected, vectors } = read(`${CIRCUIT}/index.json`) as {
  expected: { iban: string; address: string; publicKeyPem: string; rotatedKeyPem: string }
  vectors: { name: string; body: string; signature: string }[]
}
const proven = read(`${CIRCUIT}/circuitPublicInputs.json`) as {
  dueKeyHash: string
  ibanHash: string
  depositAddressHash: string
  addressLength: number
}

const captured = read(
  "../../../backend/invoice-scanner/test/fixtures/due/deliveredEvents.json",
) as {
  publicKeyPem: string
  otherEndpointPublicKeyPem: string
  recipientIban: string
  deliveries: { signature: string; rawBody: string }[]
  cryptoTransfers: {
    source: { details?: { address?: string } }
    destination: { details?: { IBAN?: string } }
    transferInstructions: { details?: { address?: string } }
    breakdown?: unknown
  }[]
}

const vector = (name: string) => {
  const found = vectors.find((v) => v.name === name)
  if (!found) throw new Error(`no vector named ${name}`)
  return found
}

const witness = (name: string, over: { iban?: string; pem?: string } = {}) => {
  const { body, signature } = vector(name)
  return readDueWebhook({
    webhook: { rawBody: body, signature },
    publicKeyPem: over.pem ?? expected.publicKeyPem,
    iban: over.iban ?? expected.iban,
  })
}

const refusalOf = async (run: () => Promise<unknown>) => {
  try {
    await run()
  } catch (error) {
    if (error instanceof DueRefused) return error.refusal
    throw error
  }
  throw new Error("expected a refusal")
}

/** A delivered event's `data` is the REST transfer minus `breakdown`, in the real envelope. */
const deliveredBody = (index: number) => {
  const { breakdown: _dropped, ...data } = captured.cryptoTransfers[index]!
  return JSON.stringify({ ...JSON.parse(captured.deliveries[0]!.rawBody), data })
}

describe("the browser's copy of the payout rule", () => {
  it("agrees with a circuit run about every public input", async () => {
    const { publicInputs } = await witness("valid")
    expect(fieldToHex(publicInputs.dueKeyHash)).toBe(proven.dueKeyHash)
    expect(fieldToHex(publicInputs.ibanHash)).toBe(proven.ibanHash)
    expect(fieldToHex(publicInputs.depositAddressHash)).toBe(proven.depositAddressHash)
    expect(publicInputs.depositAddress).toBe(expected.address)
    expect(publicInputs.depositAddress.length).toBe(proven.addressLength)
  })

  it("names a rotated key differently, so the registry admits one and not the other", () => {
    expect(dueKeyHash(expected.rotatedKeyPem)).not.toBe(dueKeyHash(expected.publicKeyPem))
  })

  it("reads the deposit address past the payer's own wallet, on real transfers", () => {
    for (const [index, transfer] of captured.cryptoTransfers.entries()) {
      const fields = readDueFields(deliveredBody(index))
      expect(fields.address).toBe(transfer.transferInstructions.details?.address)
      expect(fields.address).not.toBe(transfer.source.details?.address)
      expect(fields.iban).toBe(transfer.destination.details?.IBAN)
    }
  })
})

describe("a DUE webhook signature, in the browser", () => {
  it("verifies over the raw body of every delivery DUE sent", async () => {
    for (const delivery of captured.deliveries) {
      expect(
        await verifyDueWebhook({
          rawBody: delivery.rawBody,
          signature: delivery.signature,
          publicKeyPem: captured.publicKeyPem,
        }),
      ).toBe(true)
    }
  })

  it("does not verify under another live endpoint's key", async () => {
    const delivery = captured.deliveries[0]!
    expect(
      await verifyDueWebhook({
        rawBody: delivery.rawBody,
        signature: delivery.signature,
        publicKeyPem: captured.otherEndpointPublicKeyPem,
      }),
    ).toBe(false)
  })

  it("does not verify once a byte of the body moves", async () => {
    const delivery = captured.deliveries[0]!
    expect(
      await verifyDueWebhook({
        rawBody: delivery.rawBody.replace(captured.recipientIban, "FR1420041010050500013M02606"),
        signature: delivery.signature,
        publicKeyPem: captured.publicKeyPem,
      }),
    ).toBe(false)
  })

  it("refuses a header that is not 64 bytes of hex", async () => {
    const { rawBody } = captured.deliveries[0]!
    for (const signature of [null, "", "zz", "00".repeat(63), "00".repeat(65)]) {
      expect(
        await verifyDueWebhook({ rawBody, signature, publicKeyPem: captured.publicKeyPem }),
      ).toBe(false)
    }
  })
})

describe("what the rule refuses", () => {
  it("refuses a body two IBANs long rather than choosing one", async () => {
    expect(await refusalOf(() => witness("two IBANs"))).toBe("webhook carries more than one IBAN")
  })

  it("refuses a fiat-funded transfer, which has no per-transfer address to pin", async () => {
    expect(await refusalOf(() => witness("no deposit address"))).toBe(
      "webhook carries no deposit address",
    )
  })

  it("refuses an address DUE keeps rather than issues per transfer", async () => {
    expect(await refusalOf(() => witness("an address DUE keeps"))).toBe(
      "webhook funds no disposable account",
    )
  })

  it("refuses an IBAN that is not the one the invoice named", async () => {
    expect(await refusalOf(() => witness("valid", { iban: "FR1420041010050500013M02606" }))).toBe(
      "webhook names another account",
    )
  })

  it("refuses a body over the length the circuit proves", async () => {
    const { signature } = vector("valid")
    expect(
      await refusalOf(() =>
        readDueWebhook({
          webhook: { rawBody: "x".repeat(BODY_MAX_LEN + 1), signature },
          publicKeyPem: expected.publicKeyPem,
          iban: expected.iban,
        }),
      ),
    ).toBe("webhook is over the provable length")
  })
})

describe("polling the sink", () => {
  const sinkReturning = (...pages: SignedDueWebhook[][]) => {
    let call = 0
    return async () =>
      new Response(JSON.stringify({ deliveries: pages[Math.min(call++, pages.length - 1)] }), {
        status: 200,
      })
  }

  const poll = (fetchStub: typeof fetch) =>
    pollDueWebhook({
      sinkUrl: "http://127.0.0.1:8099",
      transferId: "tf_01JQZ8K3M7N2P5R8T1V4X6Y9AB",
      publicKeyPem: expected.publicKeyPem,
      iban: expected.iban,
      intervalMs: 1,
      timeoutMs: 500,
      fetch: fetchStub,
    })

  it("waits for the delivery that carries a deposit address", async () => {
    const valid = vector("valid")
    const witness = await poll(
      sinkReturning([], [{ rawBody: valid.body, signature: valid.signature }]),
    )
    expect(witness.publicInputs.depositAddress).toBe(expected.address)
  })

  it("walks past a blob the sink took but DUE never signed", async () => {
    // The sink stores anything. A forgery beside a real delivery must not hide the real one.
    const valid = vector("valid")
    const forged = { rawBody: valid.body.replace(expected.address, "0x" + "1".repeat(40)) }
    const witness = await poll(
      sinkReturning([
        { ...forged, signature: valid.signature },
        { rawBody: valid.body, signature: valid.signature },
      ]),
    )
    expect(witness.publicInputs.depositAddress).toBe(expected.address)
  })

  it("gives up rather than hanging when no delivery is provable", async () => {
    const fiat = vector("no deposit address")
    await expect(
      poll(sinkReturning([{ rawBody: fiat.body, signature: fiat.signature }])),
    ).rejects.toThrow(DueRefused)
  })
})
