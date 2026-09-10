/**
 * `prove.html`'s script: the proving document, in both the shapes it is used in.
 *
 * As an offscreen document it answers the background worker. Opened directly as an extension page
 * it shows what the environment offers and lets a proof be run by hand — the same code path, so
 * what a developer measures on the page is what the worker gets.
 *
 * `window.invoiceProve` is the handle a headless browser drives. It is the only reason this file
 * touches `window` at all.
 */

import { proveBody, probe, startProvingHost } from "../offscreen/host"
import { startProvingQueue } from "../queue/runner"

declare global {
  interface Window {
    invoiceProve: {
      probe: typeof probe
      run: (body: Uint8Array, threads?: number) => Promise<unknown>
      log: string[]
    }
  }
}

const log: string[] = []
const record = (message: string) => {
  log.push(`${new Date().toISOString()} ${message}`)
  const view = document.getElementById("log")
  if (view) view.textContent = log.slice(-200).join("\n")
}

const environment = probe()
const status = document.getElementById("status")
if (status) {
  status.textContent = environment.blocked
    ? `cannot prove here: ${environment.blocked}`
    : `ready — ${environment.hardwareConcurrency} threads, cross-origin isolated`
  status.dataset.blocked = String(environment.blocked !== null)
}
record(JSON.stringify(environment))

/** `?threads=` pins the pool, the way `run(body, threads)` does, so a measurement is comparable. */
const pinned = Number(new URLSearchParams(location.search).get("threads")) || undefined

window.invoiceProve = {
  probe,
  log,
  async run(body, threads) {
    const report = await proveBody(body, {
      ...(threads !== undefined ? { threads } : {}),
      log: record,
      onProgress: (p) => record(`${p.done}/${p.total} ${p.stage} ${p.label} ${p.ms}ms`),
    })
    return {
      claim: report.leaves[report.leaves.length - 1].claim,
      proofFields: report.leaves[0].proofFields.length,
      chunks: report.plan.chunks.length,
      // The claims are dropped here: a claim is `CLAIM_FIELDS` wide and this crosses
      // `page.evaluate`.
      timings: report.timings.map(({ claim, ...step }) => ({
        ...step,
        candCount: claim.candCount,
      })),
      totalMs: report.totalMs,
      bodyDigest: Array.from(report.bodyDigest)
        .map((b) => b.toString(16).padStart(2, "0"))
        .join(""),
    }
  },
}

// Harmless when the page is opened by hand: nothing sends on this channel but the worker.
if (typeof chrome !== "undefined" && chrome.runtime?.onMessage) {
  startProvingHost({ log: record, ...(pinned ? { threads: pinned } : {}) })
  // Only the document the worker opened, never a copy opened by hand in a tab: two provers would
  // share one thread pool and take a job each.
  if (new URLSearchParams(location.search).has("queue"))
    startProvingQueue({ log: record, ...(pinned ? { threads: pinned } : {}) })
}
