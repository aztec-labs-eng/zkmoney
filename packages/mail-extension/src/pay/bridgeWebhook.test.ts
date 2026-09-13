/**
 * The browser's copy of the payout rule, against a real proof and against real deliveries.
 *
 * Two things are pinned. Agreement: `compactPublicInputs.json` holds the public inputs of a proof
 * the circuit really produced, so a case matching it is this file and the circuit reading the same
 * bytes the same way. And that the bytes are Bridge's: the deliveries in `deliveredEvents.json` were
 * captured from the Bridge sandbox with Bridge's own signatures and key, and nothing here chose
 * their field names, their key order or their double digest.
 */

import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { beforeAll, describe, expect, it } from "vitest"

import { barrettReduction, modulusOf, toLimbs } from "../prove/tree/dkim"
import { toField } from "../prove/tree/field"
import { finalizeDestination } from "./destination"
import { fieldToHex, packStringToFields } from "./fields"
import { packCurrency } from "./money"
import { signStandInDelivery } from "./standInDelivery"
import {
  BridgeRefused,
  bridgeTransfer,
  ibanHash,
  parseSignatureHeader,
  payoutCommitment,
  payoutDestinationHash,
  pollBridgeWebhook,
  readBridgeFields,
  readBridgeWebhook,
  SIGNED_MAX_LEN,
  spki,
  ukAccountHash,
  verifyBridgeWebhook,
  type SignedBridgeWebhook,
} from "./bridgeWebhook"

const HERE = dirname(fileURLToPath(import.meta.url))
const read = (path: string) => JSON.parse(readFileSync(resolve(HERE, path), "utf-8"))

const CIRCUIT = "../../../contracts/circuits/payoutAttest/test/vectors/out"
const { expected, vectors } = read(`${CIRCUIT}/index.json`) as {
  expected: {
    intentId: string
    iban: string
    address: string
    stamp: number
    publicKeyPem: string
    ibanHash: string
    commitment: string
    depositAddressHash: string
    addressLength: number
    destinationMinor: string
    destinationCurrency: string
    keyLimbs: { bridge: { modulus: string[]; redc: string[] } }
  }
  vectors: { name: string; signed: string; signature: string[]; signatureHeader: string }[]
}
const proven = read(`${CIRCUIT}/compactPublicInputs.json`) as { publicInputs: string[] }

const captured = read(
  "../../../backend/invoice-scanner/test/fixtures/bridge/deliveredEvents.json",
) as {
  publicKeyPem: string
  intentId: string
  iban: string
  deliveries: {
    eventType: string
    transferId: string
    clientReferenceId: string
    depositAddress: string
    signature: string
    rawBody: string
  }[]
}

/** `payDestination.test.ts` in invoice-scanner pins these against the destination circuit. */
const GB = "0x0cdb71961b3d82f7c9f928bbdb583c3da1a655c86cf7d6441dbea4d6ca7ff70d"
const DE = "0x25e702fbabdc50820331db210dec66c390a1cc68aef59ac9164517b053cb4945"
const UK = "0x2824983a57f291ba1500a04e02ad191f7d690455a5574336be04ad2e1913f148"

const vector = (name: string) => {
  const found = vectors.find((v) => v.name === name)
  if (!found) throw new Error(`no vector named ${name}`)
  // The endpoint holds the body and the header; the timestamp travels in the header.
  return {
    ...found,
    webhook: {
      rawBody: found.signed.slice(`${expected.stamp}.`.length),
      signature: found.signatureHeader,
    },
  }
}

const witness = (name: string, over: { intentId?: string; pem?: string } = {}) =>
  readBridgeWebhook({
    webhook: vector(name).webhook,
    publicKeyPem: over.pem ?? expected.publicKeyPem,
    intentId: over.intentId ?? expected.intentId,
    destination: { iban: expected.iban },
  })

const refusalOf = async (run: () => Promise<unknown>) => {
  try {
    await run()
  } catch (error) {
    if (error instanceof BridgeRefused) return error.refusal
    throw error
  }
  throw new Error("expected a refusal")
}

describe("the hashes on the seam", () => {
  it("are the ones the destination circuit and the service pin", () => {
    expect(fieldToHex(ibanHash("GB33BUKB20201555555555"))).toBe(GB)
    expect(fieldToHex(ibanHash("DE89370400440532013000"))).toBe(DE)
    expect(fieldToHex(ukAccountHash({ accountNumber: "12345678", sortCode: "20-00-00" }))).toBe(UK)
  })

  it("reduce a UK pair the way the leaves' folded state reduces it", () => {
    const [account] = packStringToFields("12345678", 8)
    const [sort] = packStringToFields("20-00-00", 8)
    const reduced = finalizeDestination({
      iban: "0x0",
      ibanSplit: false,
      account: toField(account!),
      accountSplit: false,
      sort: toField(sort!),
      sortSplit: false,
    })
    expect(reduced).toMatchObject({ named: true, via: "UK account" })
    expect(reduced.named && reduced.hash).toBe(BigInt(UK))
  })

  it("mint the commitment the circuit's vectors were generated with", () => {
    expect(fieldToHex(payoutCommitment(expected.intentId, { iban: expected.iban }))).toBe(
      expected.commitment,
    )
    expect(fieldToHex(payoutDestinationHash({ iban: expected.iban }))).toBe(expected.ibanHash)
  })

  it("open a reference a real Bridge delivery carried", () => {
    const real = captured.deliveries.find((d) => d.clientReferenceId.startsWith("0x"))!
    expect(fieldToHex(payoutCommitment(captured.intentId, { iban: captured.iban }))).toBe(
      real.clientReferenceId,
    )
  })

  it("separate a UK pair from an IBAN, and one intent from another", () => {
    const pair = { accountNumber: "12345678", sortCode: "20-00-00" }
    expect(payoutCommitment("intent-1", { ukAccount: pair })).not.toBe(
      payoutCommitment("intent-1", { iban: "GB33BUKB20201555555555" }),
    )
    expect(payoutCommitment("intent-1", { ukAccount: pair })).not.toBe(
      payoutCommitment("intent-2", { ukAccount: pair }),
    )
  })
})

describe("the browser's copy of the payout rule", () => {
  it("agrees with a real proof about every public input it can compute", async () => {
    const { publicInputs } = await witness("compact")
    const [, iban, length, word0, word1, word2, hash, commitment, minor, currency] =
      proven.publicInputs
    expect(fieldToHex(publicInputs.ibanHash)).toBe(iban)
    expect(BigInt(length!)).toBe(BigInt(publicInputs.depositAddress.length))
    expect(packStringToFields(publicInputs.depositAddress, 66).map(toField)).toEqual(
      [word0, word1, word2].map((w) => toField(BigInt(w!))),
    )
    expect(fieldToHex(publicInputs.depositAddressHash)).toBe(hash)
    expect(fieldToHex(publicInputs.commitment)).toBe(commitment)
    expect(publicInputs.depositAddress).toBe(expected.address.toLowerCase())
    // The payee's side: minor units at two places, and the code the circuit packs big-endian.
    expect(publicInputs.destinationMinor).toBe(BigInt(minor!))
    expect(publicInputs.destinationMinor).toBe(BigInt(expected.destinationMinor))
    expect(publicInputs.destinationCurrency).toBe("EUR")
    expect(packCurrency(publicInputs.destinationCurrency)).toBe(BigInt(currency!))
    // The funding side: the token's eighteen places, the codes lowercased and packed.
    const [sourceAmount, sourceCurrency, sourceRail] = proven.publicInputs.slice(10)
    expect(publicInputs.sourceAmount).toBe(BigInt(sourceAmount!))
    expect(publicInputs.sourceCurrency).toBe("usdc")
    expect(publicInputs.sourceRail).toBe("ethereum")
    expect(BigInt(sourceCurrency!)).toBe(0x75736463n)
    expect(BigInt(sourceRail!)).toBe(0x657468657265756dn)
  })

  it("reads the destination's amount and not the funding amount", async () => {
    const { publicInputs, signed } = await witness("compact")
    expect(signed.preimage).toContain('"amount":"313.76"')
    expect(publicInputs.destinationMinor).toBe(28785n)
  })

  it("reads what to send off the deposit instructions, at the funding token's places", async () => {
    expect((await witness("compact")).publicInputs.sourceAmount).toBe(313_760_000_000_000_000_000n)
    const six = await witness("six_places")
    expect(six.publicInputs.sourceAmount).toBe(313_760_001_000_000_000_000n)
    expect(six.publicInputs.destinationMinor).toBe(28785n)
  })

  it("reads a dollar payout at two places", async () => {
    const { publicInputs } = await witness("dollars")
    expect(publicInputs.destinationMinor).toBe(1000n)
    expect(publicInputs.destinationCurrency).toBe("USD")
  })

  it("reads a pretty-printed body to the same statement", async () => {
    const compact = await witness("compact")
    const pretty = await witness("pretty")
    expect(pretty.publicInputs).toEqual(compact.publicInputs)
  })

  it("packs the key and the signature into the limbs the circuit was given", async () => {
    const modulus = await modulusOf(spki(expected.publicKeyPem))
    const hex = (limbs: bigint[]) => limbs.map((l) => `0x${l.toString(16)}`)
    expect(hex(toLimbs(modulus))).toEqual(expected.keyLimbs.bridge.modulus)
    expect(hex(toLimbs(barrettReduction(modulus)))).toEqual(expected.keyLimbs.bridge.redc)

    const { signed } = await witness("compact")
    const asInt = BigInt(
      `0x${Array.from(signed.signature, (b) => b.toString(16).padStart(2, "0")).join("")}`,
    )
    expect(hex(toLimbs(asInt))).toEqual(vector("compact").signature)
  })
})

describe("a Bridge signature, in the browser", () => {
  it("verifies every delivery Bridge sent, under the double digest", async () => {
    expect(captured.deliveries).toHaveLength(3)
    for (const delivery of captured.deliveries) {
      expect(
        await verifyBridgeWebhook({
          rawBody: delivery.rawBody,
          signature: delivery.signature,
          publicKeyPem: captured.publicKeyPem,
        }),
      ).toBe(true)
    }
  })

  it("does not verify once one byte of the body moves", async () => {
    for (const delivery of captured.deliveries) {
      const at = delivery.rawBody.indexOf(delivery.depositAddress) + 4
      const moved =
        delivery.rawBody.slice(0, at) +
        (delivery.rawBody[at] === "9" ? "8" : "9") +
        delivery.rawBody.slice(at + 1)
      expect(moved).not.toBe(delivery.rawBody)
      expect(
        await verifyBridgeWebhook({
          rawBody: moved,
          signature: delivery.signature,
          publicKeyPem: captured.publicKeyPem,
        }),
      ).toBe(false)
    }
  })

  it("does not verify once the timestamp in the header moves", async () => {
    const delivery = captured.deliveries[0]!
    expect(
      await verifyBridgeWebhook({
        rawBody: delivery.rawBody,
        signature: delivery.signature.replace(/^t=(\d+)/, (_, t: string) => `t=${Number(t) + 1}`),
        publicKeyPem: captured.publicKeyPem,
      }),
    ).toBe(false)
  })

  it("does not verify under another key", async () => {
    const delivery = captured.deliveries[0]!
    expect(
      await verifyBridgeWebhook({
        rawBody: delivery.rawBody,
        signature: delivery.signature,
        publicKeyPem: expected.publicKeyPem,
      }),
    ).toBe(false)
  })

  it("refuses a header that is not t=,v0=", async () => {
    const { rawBody } = captured.deliveries[0]!
    for (const signature of [null, "", "v0=abcd", "t=1,v0=", "t=x,v0=abcd", "t=1,v0=$$"]) {
      expect(parseSignatureHeader(signature)).toBeNull()
      expect(
        await verifyBridgeWebhook({ rawBody, signature, publicKeyPem: captured.publicKeyPem }),
      ).toBe(false)
    }
  })
})

describe("what the rule refuses", () => {
  /**
   * The captures predate fixed outputs: Bridge sized those transfers on the source side, so their
   * destination names no amount, and nothing in them says what the payee receives. The rule refuses
   * them for that reason and no other, which is checked by reading the same bytes with an amount
   * spliced into the destination: Bridge's own key order, with the one member a fixed output adds.
   */
  it("refuses the real deliveries, which predate fixed outputs, for naming no destination amount", async () => {
    const real = captured.deliveries[0]!
    expect(
      await refusalOf(() =>
        readBridgeWebhook({
          webhook: { rawBody: real.rawBody, signature: real.signature },
          publicKeyPem: captured.publicKeyPem,
          intentId: captured.intentId,
          destination: { iban: captured.iban },
        }),
      ),
    ).toBe("webhook destination names no amount")

    const stamp = real.signature.slice(2, real.signature.indexOf(","))
    const fixed = real.rawBody.replace('"destination":{', '"destination":{"amount":"101.95",')
    const fields = readBridgeFields(`${stamp}.${fixed}`)
    expect(fields.address).toBe(real.depositAddress)
    expect(fieldToHex(fields.reference)).toBe(real.clientReferenceId)
    expect(fields.destinationMinor).toBe(10195n)
    expect(fields.destinationCurrency).toBe("USD")
    expect(fields.sourceAmount).toBe(101_950_000_000_000_000_000n)
    expect(fields.sourceRail).toBe("base")
  })

  it("refuses a real delivery whose reference is not a field", async () => {
    const probe = captured.deliveries.find((d) => d.clientReferenceId === "probe-ref-wire")!
    expect(
      await refusalOf(() =>
        readBridgeWebhook({
          webhook: { rawBody: probe.rawBody, signature: probe.signature },
          publicKeyPem: captured.publicKeyPem,
          intentId: captured.intentId,
          destination: { iban: captured.iban },
        }),
      ),
    ).toBe("webhook reference is not a field")
  })

  it("refuses a reference minted for another intent", async () => {
    expect(await refusalOf(() => witness("other_invoice"))).toBe(
      "webhook reference does not bind this invoice to this account",
    )
    expect(await refusalOf(() => witness("compact", { intentId: "intent-other" }))).toBe(
      "webhook reference does not bind this invoice to this account",
    )
  })

  it("refuses a body naming two deposit addresses rather than choosing one", async () => {
    expect(await refusalOf(() => witness("two_addresses"))).toBe(
      "webhook carries more than one deposit address",
    )
  })

  it("refuses a body carrying two destinations rather than choosing one", async () => {
    expect(await refusalOf(() => witness("two_destinations"))).toBe(
      "webhook carries more than one destination",
    )
  })

  it("refuses a destination that names no amount", async () => {
    expect(await refusalOf(() => witness("no_destination_amount"))).toBe(
      "webhook destination names no amount",
    )
  })

  it("refuses a deposit address outside the deposit instructions", async () => {
    expect(await refusalOf(() => witness("address_outside_deposit"))).toBe(
      "webhook deposit address is not in the deposit instructions",
    )
  })

  it("refuses deposit instructions that name no amount", async () => {
    expect(await refusalOf(() => witness("no_deposit_amount"))).toBe(
      "webhook deposit instructions name no amount",
    )
  })

  it("refuses a second set of deposit instructions rather than choosing one", async () => {
    expect(await refusalOf(() => witness("two_deposits"))).toBe(
      "webhook carries more than one set of deposit instructions",
    )
  })

  it("refuses an address edited after signing", async () => {
    expect(await refusalOf(() => witness("swapped_address"))).toBe(
      "webhook signature did not verify",
    )
  })

  it("refuses the same event under a rotated key", async () => {
    expect(await refusalOf(() => witness("rotated"))).toBe("webhook signature did not verify")
  })

  it("refuses a preimage over the length the circuit proves", async () => {
    const { signatureHeader } = vector("compact")
    expect(
      await refusalOf(() =>
        readBridgeWebhook({
          webhook: { rawBody: "x".repeat(SIGNED_MAX_LEN), signature: signatureHeader },
          publicKeyPem: expected.publicKeyPem,
          intentId: expected.intentId,
          destination: { iban: expected.iban },
        }),
      ),
    ).toBe("webhook is over the provable length")
  })

  it("reads values the way string_value does", () => {
    const ref = `"0x${"00".repeat(31)}ab"`
    const at = (reference: string, address: string) =>
      readBridgeFields(
        `1.{"destination":{"amount":"1","currency":"eur"},"client_reference_id":${reference},"source_deposit_instructions":{"payment_rail":"ethereum","amount":"1","currency":"usdc","to_address":${address}}}`,
      )
    expect(at(ref, '   "0xAB"')).toEqual({
      reference: 0xabn,
      address: "0xab",
      destinationMinor: 100n,
      destinationCurrency: "EUR",
      sourceAmount: 1_000_000_000_000_000_000n,
      sourceCurrency: "usdc",
      sourceRail: "ethereum",
    })
    expect(() => at('"0xab"', '"0xab"')).toThrow("not a field")
    expect(() => at(ref, `${" ".repeat(8)}"0xab"`)).toThrow("not a JSON string")
    expect(() => at(ref, "null")).toThrow("not a JSON string")
    expect(() => at(ref, '"0x\\"ab"')).toThrow("carries an escape")
    expect(() => at(ref, '""')).toThrow("empty")
    expect(() => at(ref, `"${"a".repeat(67)}"`)).toThrow("over 66")
    expect(() => at(ref, '"0xab')).toThrow("unterminated")
  })

  it("reads the destination the way flat_object and member do", () => {
    const at = (destination: string) =>
      readBridgeFields(
        `1.{"amount":"9.99","currency":"usd","client_reference_id":"0x${"00".repeat(
          31,
        )}ab","destination":${destination},"source_deposit_instructions":{"payment_rail":"ethereum","to_address":"0xab","amount":"9.99","currency":"usdc"}}`,
      )
    const paid = (destination: string) => {
      const { destinationMinor, destinationCurrency } = at(destination)
      return `${destinationMinor} ${destinationCurrency}`
    }
    // The first `"amount":` inside the braces, never the one at the top of the event.
    expect(paid('{"currency":"eur","amount":"312.40"}')).toBe("31240 EUR")
    expect(paid(' {\n "amount": "312.4",\n "currency": "gbp"\n}')).toBe("31240 GBP")
    expect(paid('{"amount":"10.0","currency":"eur"}')).toBe("1000 EUR")
    expect(paid('{"amount":"10","currency":"eur"}')).toBe("1000 EUR")
    expect(paid('{"amount":"10.500","currency":"eur"}')).toBe("1050 EUR")
    expect(() => at('{"currency":"eur"},"amount":"1"')).toThrow("names no amount")
    expect(() => at('{"amount":"1"}')).toThrow("names no currency")
    expect(() => at('{"bank":{"amount":"1"},"amount":"2","currency":"eur"}')).toThrow("nested")
    expect(() => at("null")).toThrow("not a flat object")
    expect(() => at(`{"pad":"${"x".repeat(520)}","amount":"1","currency":"eur"}`)).toThrow(
      "over 512",
    )
    expect(() => at('{"amount":"10.505","currency":"eur"}')).toThrow("finer than minor units")
    expect(() => at('{"amount":"-1","currency":"eur"}')).toThrow("not a decimal")
    expect(() => at('{"amount":"1.","currency":"eur"}')).toThrow("not a decimal")
    expect(() => at('{"amount":"1","currency":"mxn"}')).toThrow("not one the leaves read")
    expect(() => at('{"amount":"1","currency":"eu"}')).toThrow("not one the leaves read")
  })
})

describe("the signed transfer's funding instructions", () => {
  let delivery: Awaited<ReturnType<typeof signStandInDelivery>>
  beforeAll(async () => {
    delivery = await signStandInDelivery({
      intentId: "invoice-transfer-test",
      destination: { iban: expected.iban },
      amount: "313.76",
      currency: "EUR",
    })
  })
  const readDelivery = (rawBody = delivery.rawBody) => readBridgeWebhook({
    webhook: { rawBody, signature: delivery.signature },
    publicKeyPem: delivery.publicKeyPem,
    intentId: "invoice-transfer-test",
    destination: { iban: expected.iban },
  })

  it("reads the creation time from a verified signed delivery and uses the circuit's funding figures", async () => {
    const witness = await readDelivery()
    const result = bridgeTransfer(witness)
    expect(result).toMatchObject({
      id: delivery.transferId,
      state: "awaiting_funds",
      createdAt: Date.parse(JSON.parse(delivery.rawBody).event_object.created_at),
      deposit: {
        toAddress: witness.publicInputs.depositAddress,
        currency: witness.publicInputs.sourceCurrency,
        chain: witness.publicInputs.sourceRail,
      },
    })
    const [whole, fraction = ""] = result.deposit.amount.split(".")
    expect(BigInt(whole! + fraction.padEnd(18, "0"))).toBe(witness.publicInputs.sourceAmount)
  })

  it("refuses a service that changes the signed creation time to renew a stale transfer", async () => {
    const createdAt = JSON.parse(delivery.rawBody).event_object.created_at
    await expect(readDelivery(delivery.rawBody.replace(createdAt, "2099-09-10T12:46:22.859Z")))
      .rejects.toThrow("webhook signature did not verify")
  })

  it("keeps the full source amount without rounding through a floating-point number", async () => {
    const witness = await readDelivery()
    witness.publicInputs.sourceAmount = 123456789012345678901234567890123456n
    expect(bridgeTransfer(witness).deposit.amount).toBe("123456789012345678.901234567890123456")
    witness.publicInputs.sourceAmount = 1000000000000000000n
    expect(bridgeTransfer(witness).deposit.amount).toBe("1")
  })
})

describe("polling the sink", () => {
  const sinkReturning = (...pages: SignedBridgeWebhook[][]) => {
    let call = 0
    return async () =>
      new Response(JSON.stringify({ deliveries: pages[Math.min(call++, pages.length - 1)] }), {
        status: 200,
      })
  }

  const poll = (fetchStub: typeof fetch) =>
    pollBridgeWebhook({
      sinkUrl: "http://127.0.0.1:8099",
      transferId: "tr_1",
      publicKeyPem: expected.publicKeyPem,
      intentId: expected.intentId,
      destination: { iban: expected.iban },
      intervalMs: 1,
      timeoutMs: 500,
      fetch: fetchStub,
    })

  it("waits for the delivery that carries the commitment", async () => {
    const found = await poll(sinkReturning([], [vector("compact").webhook]))
    expect(found.publicInputs.depositAddress).toBe(expected.address.toLowerCase())
  })

  it("walks past a blob the sink took but Bridge never signed", async () => {
    const found = await poll(
      sinkReturning([vector("swapped_address").webhook, vector("compact").webhook]),
    )
    expect(found.publicInputs.depositAddress).toBe(expected.address.toLowerCase())
  })

  it("gives up rather than hanging when no delivery is provable", async () => {
    await expect(poll(sinkReturning([vector("other_invoice").webhook]))).rejects.toThrow(
      BridgeRefused,
    )
  })
})
