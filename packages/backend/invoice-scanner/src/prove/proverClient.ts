/**
 * The invoice-prover, as this service calls it.
 *
 * One POST carries the repaired message and comes back with a proof and its public inputs. The
 * prover is trusted for availability and never for correctness — it re-verifies the signature,
 * re-derives every anchor, and supplies `now` from its own clock — so nothing here asserts anything
 * about the message it sends, and the only figure this service records is one that came back out of
 * a proof.
 *
 * A refusal is separated into "try again" and "this will never work" at the point it is received,
 * because that distinction is what stops the runner retrying an anchor mismatch forever.
 */

import { PUBLIC_INPUT_NAMES } from "../../../invoice-prover/src/witness/circuit.js"

/** Wall clock for one call. Longer than the prover's own proof timeout, so it never cuts one short. */
const DEFAULT_TIMEOUT_MS = 600_000

/**
 * A hint the prover re-derives and compares. Never a source of truth: a caller that could point the
 * circuit at bytes of its choosing is the attack the prover's candidate rule exists to close.
 * Mirrors the `anchors` schema in invoice-prover's `routes/proveRouter.ts`; a field it does not
 * know comes back as a 400 rather than being ignored.
 */
export interface ProveAnchors {
  candidateOffsets?: number[]
}

/** What one proof published. The fields are the circuit's, undecoded: hex, as the verifier reads them. */
export interface ProofResponse {
  /** The prover's clock, in seconds, as it went into the proof. */
  now: number
  proof: string[]
  publicInputFields: string[]
  publicInputs: Record<string, string>
}

export interface ProverClient {
  prove(input: { message: Uint8Array; anchors?: ProveAnchors }): Promise<ProofResponse>
}

/**
 * A prove call that did not produce a proof. `retryable` is the whole point of the type: an
 * unreachable prover is a job to run again, a 409 anchor mismatch is a job to stop running.
 */
export class ProveFailure extends Error {
  constructor(
    readonly reason: string,
    readonly retryable: boolean,
    readonly status: number | null = null,
  ) {
    super(status === null ? reason : `${reason} (${status})`)
    this.name = "ProveFailure"
  }
}

export interface ProverClientOptions {
  /** Origin of the prover service. `/prove` is appended. */
  baseUrl: string
  /** The prover's bearer token. Absent only where the prover runs in test mode. */
  authToken?: string
  timeoutMs?: number
  fetchImpl?: typeof fetch
}

/** Rate limiting and a prover that is up but has no circuit are both "come back", not "give up". */
const retryableStatus = (status: number): boolean => status === 429 || status >= 500

function readProof(body: unknown): ProofResponse {
  const b = body as Partial<ProofResponse>
  const inputs = b?.publicInputs
  if (
    typeof b?.now !== "number" ||
    !Array.isArray(b.proof) ||
    !Array.isArray(b.publicInputFields) ||
    !inputs ||
    typeof inputs !== "object"
  ) {
    throw new ProveFailure("the prover answered with no proof", false)
  }
  for (const name of ["now", ...PUBLIC_INPUT_NAMES]) {
    if (typeof inputs[name] !== "string") {
      throw new ProveFailure(`the proof published no ${name}`, false)
    }
  }
  return {
    now: b.now,
    proof: b.proof,
    publicInputFields: b.publicInputFields,
    publicInputs: inputs,
  }
}

export function createProverClient(options: ProverClientOptions): ProverClient {
  const call = options.fetchImpl ?? fetch
  const url = new URL("/prove", options.baseUrl).toString()
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS

  return {
    async prove({ message, anchors }) {
      let res: Response
      try {
        res = await call(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(options.authToken ? { authorization: `Bearer ${options.authToken}` } : {}),
          },
          body: JSON.stringify({
            message: Buffer.from(message).toString("base64"),
            ...(anchors ? { anchors } : {}),
          }),
          signal: AbortSignal.timeout(timeoutMs),
        })
      } catch (err) {
        const timedOut = err instanceof Error && err.name === "TimeoutError"
        throw new ProveFailure(
          timedOut ? "the prover timed out" : "the prover is unreachable",
          true,
        )
      }

      if (!res.ok) {
        // Only the prover's own reason code travels. Its bodies are content-free by design and this
        // keeps them that way even if one day they are not: nothing of the message reaches a column.
        const reason = await res
          .json()
          .then((b: { reason?: string; field?: string }) => {
            if (typeof b?.reason !== "string") return "refused"
            // The field name says which anchor disagreed, which is the whole of what makes a 409
            // actionable. It names the schema, never the message.
            return typeof b.field === "string" ? `${b.reason} (${b.field})` : b.reason
          })
          .catch(() => "refused")
        throw new ProveFailure(
          `the prover refused: ${reason}`,
          retryableStatus(res.status),
          res.status,
        )
      }

      return readProof(await res.json().catch(() => null))
    },
  }
}
