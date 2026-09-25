/**
 * The campaign's answer about one candidate key, asked of its own `POST /api/admission/verify`
 * before "Use your passkey" signs anyone in. Three readings only: the key signed up here, it never
 * did, or the question could not be answered — and nothing is decided from the last.
 */

import { admissionVerifyPreimage } from "../../lib/admissionPreimage"
import { sitePath } from "../../lib/sitePath"

export type AdmissionVerdict = "known" | "unknown"

/** The verify did not answer (a rate limit, an outage, a stale clock, a timeout): retry later. */
export class AdmissionUnavailableError extends Error {
  constructor(public readonly detail: string) {
    super("Couldn't check this passkey's account right now. Try again in a moment.")
    this.name = "AdmissionUnavailableError"
  }
}

/** Covers the whole exchange, body included. */
export const ADMISSION_LOOKUP_TIMEOUT_MS = 15_000

export type AdmissionSigner = {
  address: string
  signMessage: (args: { message: string }) => Promise<string>
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null

export async function lookupAdmission(
  signer: AdmissionSigner,
  timeoutMs = ADMISSION_LOOKUP_TIMEOUT_MS,
): Promise<AdmissionVerdict> {
  const timestamp = Math.floor(Date.now() / 1000)
  const signature = await signer.signMessage({
    message: admissionVerifyPreimage(signer.address, timestamp),
  })
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(sitePath("/api/admission/verify"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ address: signer.address, timestamp, signature }),
      signal: controller.signal,
    })
    const body: unknown = await res.json().catch(() => undefined)
    if (res.status === 200 && isRecord(body) && (body.status === "granted" || body.status === "queued")) {
      return "known"
    }
    if (res.status === 404 && isRecord(body) && body.statusMessage === "Unknown address") {
      return "unknown"
    }
    throw new AdmissionUnavailableError(`admission verify answered ${res.status}`)
  } catch (err) {
    if (err instanceof AdmissionUnavailableError) throw err
    throw new AdmissionUnavailableError(err instanceof Error ? err.message : String(err))
  } finally {
    clearTimeout(timer)
  }
}
