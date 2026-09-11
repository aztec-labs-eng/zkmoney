/**
 * invoice-prover configuration.
 *
 * All env: there is no chain-bound half to resolve from a config profile, and the service holds no
 * database. On a deployed tier the secrets arrive the way every backend service gets them — SSM
 * SecureStrings loaded into process.env at boot — and locally they come from `.env`.
 */

import { resolve } from "node:path"

/** No SERVICE_PORTS entry yet; add one there when this service gets a deployed tier. */
const DEFAULT_PORT = 8066

/** One message, base64 in a JSON envelope. Bigger than any invoice the circuit can hold. */
const DEFAULT_MAX_REQUEST_BYTES = 1_048_576

/**
 * Proofs in flight. Proving is CPU-bound and multi-second, so this — not the request rate — is what
 * actually bounds the machine; a rate limit only spaces the arrivals.
 */
const DEFAULT_MAX_CONCURRENT_PROOFS = 2

const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000
const DEFAULT_RATE_LIMIT_MAX = 10

/** Wall clock for one proof, DNS lookup included. A stalled prover must not hold a slot forever. */
const DEFAULT_PROVE_TIMEOUT_MS = 300_000

/** One invoice tree: leaves and lanes, one proof at a time. Minutes, so its own bound. */
const DEFAULT_INVOICE_TIMEOUT_MS = 20 * 60_000

/** Invoice jobs held, running or waiting. A queue is what a minutes-long job needs; this bounds it. */
const DEFAULT_MAX_QUEUED_INVOICES = 8

/** How long a finished tree waits to be collected. */
const DEFAULT_INVOICE_RESULT_TTL_MS = 30 * 60_000

export interface RateLimitConfig {
  windowMs: number
  max: number
}

export interface InvoiceProverConfig {
  port: number
  /** Opens the bearer gate (local harness / CI). Never a deployed tier. */
  IS_TEST_MODE: boolean
  /** Kill-switch: mutating handlers 503 and no proof starts. */
  freeze: boolean
  /**
   * Compiled zkEmail artifact. Null means there is no prover, which is a refusal — never a proof
   * that was not computed.
   */
  circuitArtifactPath: string | null
  /** Passed through to bb when set; the backend's own default otherwise. */
  verifierTarget: string | undefined
  maxRequestBytes: number
  maxConcurrentProofs: number
  proveTimeoutMs: number
  invoiceTimeoutMs: number
  maxQueuedInvoices: number
  invoiceResultTtlMs: number
  /** Worker threads the invoice tree proves across. Absent sizes the pool from the host. */
  workers?: number | undefined
  /** bb.js threads per worker. Undefined shares the cores across the pool. */
  threads: number | undefined
  /**
   * Test mode only: a JSON file of published DKIM records that answers key lookups instead of DNS,
   * so a harness-signed message verifies here. Null means DNS.
   */
  keyRecordsPath: string | null
  rateLimit: RateLimitConfig
  /** Bearer token the caller presents. Proving is expensive; an open endpoint is a CPU sink. */
  authToken: string
}

function requireEnv(env: NodeJS.ProcessEnv, name: string): string {
  const v = env[name]?.trim()
  if (!v) throw new Error(`${name} is required`)
  return v
}

function parseIntEnv(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name]?.trim()
  if (!raw) return fallback
  const v = parseInt(raw, 10)
  if (!Number.isFinite(v) || v <= 0)
    throw new Error(`${name} must be a positive integer (got "${raw}")`)
  return v
}

/**
 * IS_TEST_MODE makes the bearer gate a pass-through, so on a deployed tier it is an auth bypass in
 * front of a CPU-bound endpoint. Fail closed: allowed only with OBSIDION_TIER unset and NODE_ENV
 * unset/test/development, unless ALLOW_TEST_MODE=true says otherwise.
 */
function assertTestModeAllowed(env: NodeJS.ProcessEnv, isTestMode: boolean): void {
  if (!isTestMode || env.ALLOW_TEST_MODE === "true") return
  const nodeEnv = env.NODE_ENV
  const deployed =
    !!env.OBSIDION_TIER || (!!nodeEnv && nodeEnv !== "test" && nodeEnv !== "development")
  if (deployed) {
    const reason = env.OBSIDION_TIER ? `OBSIDION_TIER=${env.OBSIDION_TIER}` : `NODE_ENV=${nodeEnv}`
    throw new Error(
      `refusing IS_TEST_MODE=true on ${reason} — it opens the bearer gate in front of proving; ` +
        `set ALLOW_TEST_MODE=true for a deliberate override`,
    )
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): InvoiceProverConfig {
  const IS_TEST_MODE = env.IS_TEST_MODE === "true"
  assertTestModeAllowed(env, IS_TEST_MODE)

  const artifact = env.INVOICE_PROVER_CIRCUIT_ARTIFACT?.trim()
  const keyRecords = env.INVOICE_PROVER_KEY_RECORDS?.trim()
  if (keyRecords && !IS_TEST_MODE) {
    throw new Error(
      "INVOICE_PROVER_KEY_RECORDS replaces DNS and is allowed only with IS_TEST_MODE=true",
    )
  }

  return {
    port: parseIntEnv(env, "PORT", DEFAULT_PORT),
    IS_TEST_MODE,
    freeze: env.FREEZE === "true",
    circuitArtifactPath: artifact ? resolve(artifact) : null,
    verifierTarget: env.INVOICE_PROVER_VERIFIER_TARGET?.trim() || undefined,
    maxRequestBytes: parseIntEnv(
      env,
      "INVOICE_PROVER_MAX_REQUEST_BYTES",
      DEFAULT_MAX_REQUEST_BYTES,
    ),
    maxConcurrentProofs: parseIntEnv(
      env,
      "INVOICE_PROVER_MAX_CONCURRENT_PROOFS",
      DEFAULT_MAX_CONCURRENT_PROOFS,
    ),
    proveTimeoutMs: parseIntEnv(env, "INVOICE_PROVER_TIMEOUT_MS", DEFAULT_PROVE_TIMEOUT_MS),
    invoiceTimeoutMs: parseIntEnv(
      env,
      "INVOICE_PROVER_INVOICE_TIMEOUT_MS",
      DEFAULT_INVOICE_TIMEOUT_MS,
    ),
    maxQueuedInvoices: parseIntEnv(
      env,
      "INVOICE_PROVER_MAX_QUEUED_INVOICES",
      DEFAULT_MAX_QUEUED_INVOICES,
    ),
    invoiceResultTtlMs: parseIntEnv(
      env,
      "INVOICE_PROVER_RESULT_TTL_MS",
      DEFAULT_INVOICE_RESULT_TTL_MS,
    ),
    workers: env.INVOICE_PROVER_WORKERS?.trim()
      ? parseIntEnv(env, "INVOICE_PROVER_WORKERS", 0)
      : undefined,
    threads: env.INVOICE_PROVER_THREADS?.trim()
      ? parseIntEnv(env, "INVOICE_PROVER_THREADS", 0)
      : undefined,
    keyRecordsPath: keyRecords ? resolve(keyRecords) : null,
    rateLimit: {
      windowMs: parseIntEnv(env, "INVOICE_PROVER_RATE_WINDOW_MS", DEFAULT_RATE_LIMIT_WINDOW_MS),
      max: parseIntEnv(env, "INVOICE_PROVER_RATE_MAX", DEFAULT_RATE_LIMIT_MAX),
    },
    authToken: IS_TEST_MODE
      ? env.INVOICE_PROVER_AUTH_TOKEN?.trim() ?? ""
      : requireEnv(env, "INVOICE_PROVER_AUTH_TOKEN"),
  }
}
