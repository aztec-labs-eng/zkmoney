import { createHash, randomUUID } from "node:crypto"

export const sharedStack = () => Boolean(process.env.E2E_COORDINATOR_URL)

export function suiteHandle(caseId: string): string {
  const scope = process.env.E2E_RUN_KEY
    ? `${process.env.E2E_RUN_KEY}:${process.env.E2E_SUITE_ID}:${caseId}`
    : randomUUID()
  return `${caseId.slice(0, 3)}${createHash("sha256").update(scope).digest("hex").slice(0, 12)}`
}

/** Transport retries reuse the request ID; the coordinator never submits a funding request twice. */
export async function fixtureRequest<T>(operation: string, data: object = {}): Promise<T> {
  const base = process.env.E2E_COORDINATOR_URL
  if (!base || !process.env.E2E_SUITE_ID)
    throw new Error("Shared E2E coordinator and suite ID are required")
  const url = new URL(base)
  // Loopback, or an in-process E2E world's own coordinator (sandbox-env/scripts/e2e-world).
  if (!(url.hostname === "127.0.0.1" || url.hostname.endsWith(".e2e.invalid")) || url.protocol !== "http:")
    throw new Error("E2E coordinator must be on loopback")
  const body = JSON.stringify({ id: randomUUID(), suite: process.env.E2E_SUITE_ID, ...data })
  for (let attempt = 0; ; attempt++) {
    let response: Response
    try {
      response = await fetch(new URL(operation, base), {
        method: "POST",
        headers: { "content-type": "application/json", "x-e2e-run": process.env.E2E_RUN_KEY ?? "" },
        body,
        signal: AbortSignal.timeout(240_000),
      })
    } catch (error) {
      if (attempt >= 2) throw error
      continue
    }
    const value = await response.json()
    if (!response.ok) throw new Error(`E2E ${operation}: ${value.error ?? response.status}`)
    return value as T
  }
}

/**
 * Advance the shared chain by `count` blocks beyond wherever it is when the request lands.
 *
 * The coordinator samples the tip itself: reading it here cost a second round trip into a full
 * stack health sweep, and this runs on a two-second poll in every lane.
 */
export async function sharedProgress(count = 1): Promise<void> {
  await fixtureRequest("progress", { count })
}
