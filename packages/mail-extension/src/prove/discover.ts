/**
 * Which prover a job goes to when nobody has said.
 *
 * The keeper looks for a running `@obsidion/invoice-prover`: first the one the invoice service's
 * `/health` names, then the build's default origin. A prover that answers `/health` with the tree
 * on disk, and that the extension can present a token to, takes the job; nothing answering means
 * the browser proves, as it always could. So a reader with the service beside them gets it without
 * pressing anything, and a reader without it is never left waiting on a prover that is not there.
 *
 * Plain `fetch` and nothing else: the origins and the token are the caller's, so the same module
 * typechecks under Node, where the prover imports the pipeline beside it.
 */

import type { ProverConfig, ProverVia } from "./prover"

export type { ProverVia }

export interface ChosenProver {
  config: ProverConfig
  via: ProverVia
}

export interface DiscoverOptions {
  /** The invoice service whose `/health` names a prover. */
  scannerOrigin: string
  /** Tried after the named one. */
  defaultOrigin: string
  /** Presented to a prover outside test mode. Absent, such a prover is passed over. */
  token?: string | undefined
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

/** A prover is on the same machine or it is not worth waiting for. */
const PROBE_MS = 1_500

/** Probes the candidates in order; never reads the setting. */
export async function discoverProver(options: DiscoverOptions): Promise<ChosenProver> {
  const call = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? PROBE_MS
  const token = options.token
  const named = await namedByService(call, options.scannerOrigin, timeoutMs)
  const candidates = [...new Set([named, options.defaultOrigin])].filter(
    (origin): origin is string => origin !== null,
  )
  for (const origin of candidates) {
    const health = await proverHealth(call, origin, timeoutMs)
    if (!health || health.invoiceTree !== "configured") continue
    if (!health.testMode && !token) continue
    return {
      config: { where: "remote", baseUrl: origin, ...(token ? { authToken: token } : {}) },
      via: "discovered",
    }
  }
  return { config: { where: "local" }, via: "fallback" }
}

/** The origin in the service's `proving: "queued to <url>, …"` line, or null. */
export function proverNamedBy(health: unknown): string | null {
  const proving = (health as { lanes?: { proving?: unknown } } | undefined)?.lanes?.proving
  if (typeof proving !== "string") return null
  const match = /queued to (\S+?)(?:,|$)/.exec(proving)
  if (!match) return null
  try {
    return new URL(match[1]!).origin
  } catch {
    return null
  }
}

async function namedByService(
  call: typeof fetch,
  origin: string,
  timeoutMs: number,
): Promise<string | null> {
  return proverNamedBy(await health(call, origin, timeoutMs))
}

interface ProverHealth {
  invoiceTree?: string
  testMode?: boolean
}

async function proverHealth(
  call: typeof fetch,
  origin: string,
  timeoutMs: number,
): Promise<ProverHealth | null> {
  const body = await health(call, origin, timeoutMs)
  return body && typeof body === "object" ? (body as ProverHealth) : null
}

async function health(call: typeof fetch, origin: string, timeoutMs: number): Promise<unknown> {
  try {
    const response = await call(new URL("/health", origin).toString(), {
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!response.ok) return null
    return await response.json()
  } catch {
    return null
  }
}
