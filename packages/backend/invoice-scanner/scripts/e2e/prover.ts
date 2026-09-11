/**
 * The prover service, with the two things a run cannot have faked at the seams it already declares.
 *
 * `invoice-prover` runs for real: its own express app, its own `/prove` route, its own bearer gate
 * and concurrency gate, and `buildWitness` re-verifying the DKIM signature and re-deriving every
 * anchor from the bytes that arrive. Two of its own `AppOverrides` are supplied, and nothing else:
 *
 * - `resolveKey`, because the corpus key that signed the invoice is published in no DNS;
 * - `prover`, because there is no compiled circuit and no `bb` here.
 *
 * The stand-in returns the circuit's public-input layout with an EMPTY proof array, which is the
 * loudest available way of saying no proof exists. What it fills in comes out of the witness's own
 * signed body — the canonical bytes `bh=` covers — so `amount`, `currency` and `ibanHash` are read
 * from the same signed message the escrow will be built against, not handed in by the caller.
 *
 * `ibanHash` covers either destination form, the way `invoice_destination::finalize` does: the
 * IBAN when the body printed one, the hashed UK pair when it printed that instead. This reads the
 * signed bytes independently of `buildWitness`, so a disagreement between the two would be a real
 * one.
 */

import type { AddressInfo } from "node:net"

import createProverApp from "../../../invoice-prover/app.js"
import type { InvoiceProverConfig } from "../../../invoice-prover/src/config.js"
import type { Proof, Prover } from "../../../invoice-prover/src/prover/index.js"
import type { ProveWitness } from "../../../invoice-prover/src/witness/build.js"
import { PUBLIC_INPUT_NAMES } from "../../../invoice-prover/src/witness/circuit.js"

import { classify } from "../../src/mailcore/classify.js"
import { fromFieldHex } from "../../src/pay/fields.js"
import { destinationHash } from "../../src/pay/payoutAttestation.js"
import { payoutInBody } from "../../src/pay/payoutDetails.js"

/** What `classify.nr` compares a currency against: three ASCII bytes, big-endian. */
function currencyField(code: string): bigint {
  return [...code].reduce((acc, ch) => (acc << 8n) | BigInt(ch.charCodeAt(0)), 0n)
}

const hex = (value: bigint): string => `0x${value.toString(16)}`

/** A public input the circuit derives and nothing outside it can. Zero, and named in the report. */
const UNCOMPUTED = "0x0"

export const UNCOMPUTED_PUBLIC_INPUTS = [
  "payeeDomainHash",
  "reference",
  "nullifier",
  "signerKeyHash",
] as const

export function standInProver(): Prover {
  return {
    circuit: "stand-in — no circuit is compiled here, and nothing it returns is a proof",
    async prove(witness: ProveWitness): Promise<Proof> {
      // The bytes the signature covers, which is the window the circuit's classifier scans.
      const signed = witness.body.tail.toString("latin1")
      const picked = classify(signed)
      if (!picked) throw new Error("the signed body carries no payable total")
      const payout = payoutInBody(signed)
      // Either form. The circuit hashes whichever the body printed, and a UK invoice prints no IBAN.
      const destination = payout ? destinationHash(payout) : null

      const inputs: Record<(typeof PUBLIC_INPUT_NAMES)[number], string> = {
        payeeDomainHash: UNCOMPUTED,
        amount: hex(picked.cents),
        currency: hex(currencyField(picked.currency)),
        reference: UNCOMPUTED,
        nullifier: UNCOMPUTED,
        signerKeyHash: UNCOMPUTED,
        ibanHash: destination ? hex(fromFieldHex(destination)) : UNCOMPUTED,
      }
      return {
        // Empty on purpose: there is nothing here a verifier could check.
        proof: [],
        publicInputs: [hex(BigInt(witness.now)), ...PUBLIC_INPUT_NAMES.map((n) => inputs[n])],
      }
    },
  }
}

export interface RunningProver {
  origin: string
  /** What `/health` reports the circuit as. Carried into the run's report verbatim. */
  circuit: string
  close(): Promise<void>
}

export interface StartProverOptions {
  /** The DKIM key the invoice was signed with, so the prover resolves it without DNS. */
  key: { domain: string; selector: string; spki: string }
}

export async function startProver(options: StartProverOptions): Promise<RunningProver> {
  const config: InvoiceProverConfig = {
    port: 0,
    IS_TEST_MODE: true,
    freeze: false,
    circuitArtifactPath: null,
    verifierTarget: undefined,
    maxRequestBytes: 1_048_576,
    maxConcurrentProofs: 1,
    proveTimeoutMs: 60_000,
    invoiceTimeoutMs: 60_000,
    maxQueuedInvoices: 1,
    invoiceResultTtlMs: 60_000,
    threads: undefined,
    keyRecordsPath: null,
    rateLimit: { windowMs: 60_000, max: 100 },
    authToken: "",
  }
  const prover = standInProver()
  const { app } = createProverApp(config, {
    prover,
    resolveKey: async (domain, selector) =>
      domain === options.key.domain && selector === options.key.selector ? options.key.spki : null,
  })

  const server = app.listen(0)
  await new Promise((r) => server.once("listening", r))
  const port = (server.address() as AddressInfo).port
  return {
    origin: `http://127.0.0.1:${port}`,
    circuit: prover.circuit ?? "none",
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}
