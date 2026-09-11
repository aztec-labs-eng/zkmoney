import type { InvoiceProverConfig } from "../../src/config.js"

/** One config literal for the suites; each spreads its own overrides on top. */
export function testConfig(over: Partial<InvoiceProverConfig> = {}): InvoiceProverConfig {
  return {
    port: 0,
    IS_TEST_MODE: true,
    freeze: false,
    circuitArtifactPath: null,
    verifierTarget: undefined,
    maxRequestBytes: 1_048_576,
    maxConcurrentProofs: 2,
    proveTimeoutMs: 30_000,
    invoiceTimeoutMs: 30_000,
    maxQueuedInvoices: 8,
    invoiceResultTtlMs: 60_000,
    threads: undefined,
    keyRecordsPath: null,
    rateLimit: { windowMs: 60_000, max: 10 },
    authToken: "prover-token",
    ...over,
  }
}
