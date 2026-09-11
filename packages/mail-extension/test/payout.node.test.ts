/**
 * The browser witness builder against the real payout circuit.
 *
 * `bridgeWebhook.test.ts` pins the reader to a proof's public inputs; this proves one, so the limbs,
 * the padding and the input names are what the artifact takes and not what a reader assumes. Behind
 * `PROVE=1`, because it is a real UltraHonk proof.
 */

import { describe, expect, it } from "vitest"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

import { readCircuit } from "../circuitSource"
import { readBridgeWebhook } from "../src/pay/bridgeWebhook"
import { fieldToHex } from "../src/pay/fields"
import { packCurrency } from "../src/pay/money"
import { packCode, provePayout, type PayoutArtifact } from "../src/pay/payoutProof"

const CIRCUITS = fileURLToPath(new URL("../../contracts/circuits/", import.meta.url))
const VECTORS = `${CIRCUITS}payoutAttest/test/vectors/out/`
const read = (path: string) => JSON.parse(readFileSync(path, "utf8"))

describe("the payout proof", () => {
  it("publishes what the circuit's own run published, key hash included", async () => {
    const { expected, vectors } = read(`${VECTORS}index.json`) as {
      expected: { intentId: string; iban: string; stamp: number; publicKeyPem: string }
      vectors: { name: string; signed: string; signatureHeader: string }[]
    }
    const { publicInputs } = read(`${VECTORS}compactPublicInputs.json`) as {
      publicInputs: string[]
    }
    const compact = vectors.find((v) => v.name === "compact")!

    const witness = await readBridgeWebhook({
      webhook: {
        rawBody: compact.signed.slice(`${expected.stamp}.`.length),
        signature: compact.signatureHeader,
      },
      publicKeyPem: expected.publicKeyPem,
      intentId: expected.intentId,
      destination: { iban: expected.iban },
    })

    const found = readCircuit(CIRCUITS, "payout")
    if (!found) throw new Error("no payout circuit on disk")
    const artifact = JSON.parse(found.json.toString("utf8")) as PayoutArtifact
    const proof = await provePayout(artifact, witness)

    expect(
      [
        proof.bridgeKeyHash,
        proof.ibanHash,
        BigInt(proof.addressLength),
        ...proof.address.map(BigInt),
        proof.depositAddressHash,
        proof.commitment,
        proof.destinationMinor,
        packCurrency(proof.destinationCurrency)!,
        proof.sourceAmount,
        packCode(proof.sourceCurrency),
        packCode(proof.sourceRail),
      ].map(fieldToHex),
    ).toEqual(publicInputs.map((f) => fieldToHex(BigInt(f))))
    console.log(`execute ${proof.executeMs}ms prove ${proof.proveMs}ms verify ${proof.verifyMs}ms`)
  }, 600_000)
})
