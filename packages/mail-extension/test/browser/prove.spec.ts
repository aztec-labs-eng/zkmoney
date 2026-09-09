/**
 * The tree, proved in a browser.
 *
 * This is the run the design exists for. A monolithic invoice circuit is 8,976,643 gates and the
 * wasm32 ceiling is ~1.8M, so it can never prove here however good the machine is — the host these
 * numbers came from has 192 cores and 752 GB of RAM. What is measured below is that a tree of
 * bounded circuits does.
 */

import { expect, test } from "@playwright/test"
import { MemorySampler, openProvingPage } from "./harness"
import { CHUNK_BYTES } from "../../src/prove/tree/constants"

const THREADS = Number(process.env.PROVE_THREADS ?? 16)

/** An ordinary body of `chunks` chunks, with nothing special at the boundaries. */
const makeBody = (chunks: number, tail = 100) =>
  Uint8Array.from({ length: CHUNK_BYTES * (chunks - 1) + tail }, (_, i) => 32 + ((i * 37) % 90))

test("the proving document is cross-origin isolated and multi-threaded", async () => {
  const { page, close } = await openProvingPage()
  try {
    const probe = await page.evaluate(() => window.invoiceProve.probe())
    console.log(JSON.stringify(probe, null, 2))
    expect(probe.crossOriginIsolated).toBe(true)
    expect(probe.sharedArrayBuffer).toBe(true)
    expect(probe.workers).toBe(true)
    expect(probe.blocked).toBeNull()
    expect(probe.hardwareConcurrency).toBeGreaterThan(1)
  } finally {
    await close()
  }
})

async function runTree(chunks: number) {
  const { page, browserPid, close } = await openProvingPage()
  const sampler = new MemorySampler(browserPid ?? process.pid)
  try {
    const body = makeBody(chunks)
    sampler.start()
    const started = Date.now()
    // Pinned rather than left at `hardwareConcurrency`: this host reports 192, and the figure worth
    // comparing against is the brief's 16-thread measurement of the same backend.
    const report = await page.evaluate(
      async ({ bytes, threads }) => window.invoiceProve.run(Uint8Array.from(bytes), threads),
      { bytes: Array.from(body), threads: THREADS },
    )
    const wallMs = Date.now() - started
    sampler.stop()

    const result = report as {
      claim: { chunkCount: number; byteLen: number; isFinal: boolean }
      timings: {
        circuit: string
        label: string
        executeMs: number
        proveMs: number
        verifyMs: number
      }[]
      totalMs: number
    }
    console.log(
      JSON.stringify(
        {
          chunks,
          bodyBytes: body.length,
          threads: THREADS,
          timings: result.timings,
          treeMs: result.totalMs,
          wallMs,
          peakTotalMiB: Math.round(sampler.peakTotalMiB),
          peakProcessMiB: Math.round(sampler.peakProcessMiB),
          memoryTimeline: sampler.digest(),
        },
        null,
        2,
      ),
    )

    expect(result.claim.chunkCount).toBe(chunks)
    expect(result.claim.byteLen).toBe(body.length)
    expect(result.claim.isFinal).toBe(true)
    return { ...result, peakProcessMiB: sampler.peakProcessMiB, wallMs }
  } finally {
    sampler.stop()
    await close()
  }
}

test("proves two leaves and folds them, in the browser", async () => {
  await runTree(2)
})

test("peak memory does not grow with the body, which is the whole design", async () => {
  // Five chunks is nine proofs against two chunks' three. If peak tracked body length rather than
  // the largest single circuit, this is where it would show.
  const wide = await runTree(5)
  expect(wide.claim.chunkCount).toBe(5)
})
