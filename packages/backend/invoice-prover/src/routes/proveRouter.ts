/**
 * POST /prove — a repaired message and its anchor offsets in, a proof and its public inputs out.
 *
 * The anchors are a CHECKED HINT and never a source of truth. The scanner already found where the
 * signing domain, the From domain and the currency figures sit, and sending them saves nobody any
 * work here: every one is re-derived from the message and compared. A service that took the
 * caller's offsets would let the caller point the circuit at bytes of its choosing, which is the
 * whole attack the candidate-completeness rule exists to close. A mismatch is a 409, because it
 * means the scanner and the prover are looking at different messages and one of them is stale.
 *
 * `now` is the service's clock. A caller-supplied one would let an expired signature be proved
 * fresh, and it is a public input, so the verifier sees the value that was actually used.
 */

import { Router } from "express"
import { z } from "zod"

import type { InvoiceProverConfig } from "../config.js"
import { HttpError, respondHttpError } from "../httpError.js"
import { log } from "../logging.js"
import { ConcurrencyGate } from "../gating/rateLimiting.js"
import type { Prover } from "../prover/index.js"
import { buildWitness, type KeyResolver, type ProveWitness } from "../witness/build.js"
import { PUBLIC_INPUT_NAMES } from "../witness/circuit.js"
import { validateBody } from "./validation.js"

const sequence = z.object({
  index: z.number().int().nonnegative(),
  length: z.number().int().nonnegative(),
})

/** Everything optional: a caller that computed an anchor gets it checked, one that did not does not. */
const anchors = z.object({
  dkimField: sequence.optional(),
  fromField: sequence.optional(),
  sdid: sequence.optional(),
  fromDomain: sequence.optional(),
  bodyHashIndex: z.number().int().nonnegative().optional(),
  expiry: z.number().int().nonnegative().optional(),
  candidateOffsets: z.array(z.number().int().nonnegative()).optional(),
})

const proveRequest = z.object({
  /** The repaired message, base64 of the delivered bytes. */
  message: z.string().min(1),
  anchors: anchors.optional(),
})

export type ProveRequest = z.infer<typeof proveRequest>
export type ProveAnchors = z.infer<typeof anchors>

export interface ProveRouterDeps {
  config: InvoiceProverConfig
  prover: Prover
  gate: ConcurrencyGate
  /** How the signer's key is fetched. Injected so a suite can publish a corpus key without DNS. */
  resolveKey?: KeyResolver
}

/**
 * Base64 that round-trips, in either alphabet: Gmail hands the scanner base64url, and a service
 * that only took standard base64 would refuse the exact bytes it was built for. The round-trip is
 * the strict part — Node's decoder skips characters it does not recognise, so a permissive decode
 * would silently prove a different byte string than the caller sent.
 */
export function decodeMessage(encoded: string, maxBytes: number): Buffer {
  const compact = encoded.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/")
  const padded = compact.padEnd(compact.length + ((4 - (compact.length % 4)) % 4), "=")
  const raw = Buffer.from(padded, "base64")
  if (raw.length === 0 || raw.toString("base64") !== padded) {
    throw new HttpError(400, "message is not base64", { details: { reason: "invalid_message" } })
  }
  if (raw.length > maxBytes) {
    throw new HttpError(413, "message is too large", { details: { reason: "message_too_large" } })
  }
  return raw
}

const sameSequence = (a: { index: number; length: number }, b: { index: number; length: number }) =>
  a.index === b.index && a.length === b.length

/** Each supplied anchor against the one derived here. Disagreement means a stale scan, not a proof. */
function checkAnchors(witness: ProveWitness, supplied: ProveAnchors | undefined): void {
  if (!supplied) return
  const derived = witness.dkim.anchors

  const mismatch = (field: string): never => {
    throw new HttpError(409, "anchor does not match the message", {
      details: { reason: "anchor_mismatch", field },
    })
  }

  if (supplied.dkimField && !sameSequence(supplied.dkimField, derived.dkimField)) {
    mismatch("dkimField")
  }
  if (supplied.fromField && !sameSequence(supplied.fromField, derived.fromField)) {
    mismatch("fromField")
  }
  if (supplied.sdid && !sameSequence(supplied.sdid, derived.sdid)) mismatch("sdid")
  if (supplied.fromDomain && !sameSequence(supplied.fromDomain, derived.fromDomain)) {
    mismatch("fromDomain")
  }
  if (supplied.bodyHashIndex !== undefined && supplied.bodyHashIndex !== derived.bodyHashIndex) {
    mismatch("bodyHashIndex")
  }
  if (supplied.expiry !== undefined && supplied.expiry !== derived.expiry) mismatch("expiry")

  const offsets = supplied.candidateOffsets
  if (offsets) {
    const found = witness.classify.candidateOffsets
    if (offsets.length !== found.length || offsets.some((o, i) => o !== found[i])) {
      mismatch("candidateOffsets")
    }
  }
}

export function createProveRouter(deps: ProveRouterDeps): Router {
  const router: Router = Router()

  router.post("/", validateBody(proveRequest), async (req, res) => {
    const started = Date.now()
    try {
      const body = req.body as ProveRequest
      const raw = decodeMessage(body.message, deps.config.maxRequestBytes)
      const now = Math.floor(Date.now() / 1000)

      const witness = await buildWitness(raw, now, deps.resolveKey)
      checkAnchors(witness, body.anchors)

      const proof = await deps.gate.run(
        () => deps.prover.prove(witness),
        deps.config.proveTimeoutMs,
      )

      // `now` is the only supplied public input, so it leads; InvoiceClaim follows in declaration
      // order. A different count means the artifact is not the circuit this service knows.
      const expected = PUBLIC_INPUT_NAMES.length + 1
      if (proof.publicInputs.length !== expected) {
        throw new HttpError(500, "the circuit returned an unexpected public-input layout", {
          details: { reason: "public_input_layout" },
        })
      }

      log("proof", { ms: Date.now() - started, status: 200 })
      res.json({
        now,
        proof: proof.proof,
        publicInputFields: proof.publicInputs,
        publicInputs: Object.fromEntries(
          ["now", ...PUBLIC_INPUT_NAMES].map((name, i) => [name, proof.publicInputs[i]]),
        ),
      })
    } catch (err) {
      respondHttpError(res, err, "prove")
    }
  })

  return router
}
