/** `@obsidion/invoice-prover` over HTTP: one POST carries the message, a proof comes back. */

import { encodeBase64 } from "@obsidion/mail-core"
import { ProveFailure, type ProofResponse, type ProverTransport } from "./prover"

/** Wall clock for one call. Longer than the prover's own proof timeout, so it never cuts one short. */
const DEFAULT_TIMEOUT_MS = 600_000

export interface RemoteProverOptions {
  /** Origin of the prover service. `/prove` is appended. */
  baseUrl: string
  /** The prover's bearer token. Absent only where the prover runs in test mode. */
  authToken?: string
  timeoutMs?: number
  fetchImpl?: typeof fetch
}

/** Rate limiting and a prover that is up but has no circuit are both "come back", not "give up". */
const retryableStatus = (status: number): boolean => status === 429 || status >= 500

export function createRemoteProver(options: RemoteProverOptions): ProverTransport {
  const call = options.fetchImpl ?? fetch
  const url = new URL("/prove", options.baseUrl).toString()
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS

  return {
    async prove({ message, anchors }) {
      let response: Response
      try {
        response = await call(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(options.authToken ? { authorization: `Bearer ${options.authToken}` } : {}),
          },
          body: JSON.stringify({
            message: encodeBase64(message),
            ...(anchors ? { anchors } : {}),
          }),
          signal: AbortSignal.timeout(timeoutMs),
        })
      } catch (error) {
        const timedOut = error instanceof Error && error.name === "TimeoutError"
        throw new ProveFailure(
          timedOut ? "the prover timed out" : "the prover is unreachable",
          true,
        )
      }

      const body: unknown = await response.json().catch(() => undefined)
      if (!response.ok) {
        const detail = (body as { error?: string } | undefined)?.error ?? response.statusText
        throw new ProveFailure(detail, retryableStatus(response.status), response.status)
      }
      return readProof(body)
    },
  }
}

function readProof(body: unknown): ProofResponse {
  const proof = body as Partial<ProofResponse> | undefined
  const inputs = proof?.publicInputs
  if (
    typeof proof?.now !== "number" ||
    !Array.isArray(proof.proof) ||
    !Array.isArray(proof.publicInputFields) ||
    !inputs ||
    typeof inputs !== "object"
  ) {
    throw new ProveFailure("the prover answered with no proof", false)
  }
  return {
    now: proof.now,
    proof: proof.proof,
    publicInputFields: proof.publicInputFields,
    publicInputs: inputs,
  }
}
