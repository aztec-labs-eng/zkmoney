import type { Page } from "@playwright/test"

// Benign console.errors during a heavy boot — not app failures. The ContractService
// getInstance line is an expected first-call path; "externalized for browser" is a
// vite polyfill notice; a bare resource 404 (no stack, asset/network noise) is not a
// JS error. Real JS errors and uncaught exceptions (pageerror) still fail the test.
const BENIGN_CONSOLE_ERROR =
  /getInstance requires at least storage|externalized for browser|Failed to load resource/i

// Proof timings: the ticket prover's laps and the sdk's per-tx split (VITE_PROVE_TX_PERF_LOGS).
const PROOF_TIMING = /\[golden-ticket\]|\[Perf\]\[ProveTx\]/

/** Collects genuine page console errors + uncaught exceptions for end-of-test assertion. */
export function collectPageErrors(page: Page): string[] {
  const errors: string[] = []
  page.on("console", (msg) => {
    const text = msg.text()
    if (msg.type() === "error" && !BENIGN_CONSOLE_ERROR.test(text)) errors.push(text.slice(0, 300))
  })
  page.on("pageerror", (err) => errors.push(String(err).slice(0, 300)))
  return errors
}

/**
 * Pipes browser console warnings/errors, proof timings and uncaught exceptions to the test's
 * stdout, so a long flow that stalls (e.g. a failed background TEE connect) is diagnosable from the
 * CI log without a trace artifact, and every run carries its proving numbers. `label`
 * distinguishes the pages of a two-wallet spec.
 */
export function forwardBrowserProblems(page: Page, label = "browser"): void {
  page.on("console", (msg) => {
    const type = msg.type()
    const text = msg.text()
    const problem = type === "error" || type === "warning"
    if (problem ? BENIGN_CONSOLE_ERROR.test(text) : !PROOF_TIMING.test(text)) return
    console.log(`[${label}:${type}] ${text.slice(0, 500)}`)
  })
  page.on("pageerror", (err) => console.log(`[${label}:pageerror] ${String(err).slice(0, 500)}`))
  // A request the network failed, with Chromium's reason; a navigation cancelling its own is not one.
  page.on("requestfailed", (request) => {
    const reason = request.failure()?.errorText ?? "unknown"
    if (reason !== "net::ERR_ABORTED")
      console.log(`[${label}:requestfailed] ${request.url().slice(0, 300)} ${reason}`)
  })
}
