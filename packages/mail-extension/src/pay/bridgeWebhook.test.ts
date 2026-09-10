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
import { describe, expect, it } from "vitest"

import { barrettReduction, modulusOf, toLimbs } from "../prove/tree/dkim"
import { toField } from "../prove/tree/field"
import { finalizeDestination } from "./destination"
import { fieldToHex, packStringToFields } from "./fields"
import {
  BridgeRefused,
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
    const [, iban, length, word0, word1, word2, hash, commitment] = proven.publicInputs
    expect(fieldToHex(publicInputs.ibanHash)).toBe(iban)
    expect(BigInt(length!)).toBe(BigInt(publicInputs.depositAddress.length))
    expect(packStringToFields(publicInputs.depositAddress, 66).map(toField)).toEqual(
      [word0, word1, word2].map((w) => toField(BigInt(w!))),
    )
    expect(fieldToHex(publicInputs.depositAddressHash)).toBe(hash)
    expect(fieldToHex(publicInputs.commitment)).toBe(commitment)
    expect(publicInputs.depositAddress).toBe(expected.address.toLowerCase())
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
  it("accepts the one real delivery that carries our commitment, and names its address", async () => {
    const real = captured.deliveries[0]!
    const { publicInputs } = await readBridgeWebhook({
      webhook: { rawBody: real.rawBody, signature: real.signature },
      publicKeyPem: captured.publicKeyPem,
      intentId: captured.intentId,
      destination: { iban: captured.iban },
    })
    expect(publicInputs.depositAddress).toBe(real.depositAddress)
    expect(fieldToHex(publicInputs.commitment)).toBe(real.clientReferenceId)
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
    const at = (reference: string, address: string) =>
      readBridgeFields(`1.{"client_reference_id":${reference},"to_address":${address}}`)
    expect(at('"0xab"', '   "0xAB"')).toEqual({ reference: "0xab", address: "0xab" })
    expect(() => at('"0xab"', `${" ".repeat(8)}"0xab"`)).toThrow("not a JSON string")
    expect(() => at('"0xab"', "null")).toThrow("not a JSON string")
    expect(() => at('"0xab"', '"0x\\"ab"')).toThrow("carries an escape")
    expect(() => at('"0xab"', '""')).toThrow("empty")
    expect(() => at('"0xab"', `"${"a".repeat(67)}"`)).toThrow("over 66")
    expect(() => at('"0xab"', '"0xab')).toThrow("unterminated")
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
