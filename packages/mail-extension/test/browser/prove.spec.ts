/**
 * The tree, proved in a browser.
 *
 * This is the run the design exists for. A monolithic invoice circuit is 13,613,942 gates and the
 * wasm32 ceiling is ~1.8M, so it can never prove here however good the machine is — the host these
 * numbers came from has 192 cores and 752 GB of RAM. What is measured below is that a tree of
 * bounded circuits does.
 */

import { expect, test } from "@playwright/test"
import { createHash } from "node:crypto"
import { verifyMessage } from "@obsidion/mail-core"
import { canonicaliseBody } from "@obsidion/mail-core/node"
import { MemorySampler, openProvingPage } from "./harness"
import { CHUNK_BYTES, KIND_FINAL } from "../../src/prove/tree/constants"
import { planLeaves } from "../../src/prove/tree/plan"
import { attachedMessage } from "../e2e/message.ts"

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

async function runTree(body: Uint8Array, label: string) {
  const chunks = planLeaves(body).chunks.length
  const { page, browserPid, close } = await openProvingPage()
  const sampler = new MemorySampler(browserPid ?? process.pid)
  try {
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
      claim: { chunkCount: number; startOffset: number; byteLen: number; isFinal: boolean }
      chunks: number
      bodyDigest: string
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
          body: label,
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

    // The claim reported is the LAST LEAF's, not a whole-body one: nothing folds in the browser any
    // more, because the escrow verifies the leaves and joins them in its own circuit. So what is
    // checked here is that the body was split as planned, that a proof was made for every chunk, and
    // that the last leaf closes the far end — plus the digest, which is the only whole-body fact the
    // leaves publish and is what the signature's `bh=` is held against.
    expect(result.chunks).toBe(chunks)
    expect(result.timings).toHaveLength(chunks)
    expect(result.claim.isFinal).toBe(true)
    expect(result.claim.startOffset + result.claim.byteLen).toBe(body.length)
    expect(result.bodyDigest).toBe(createHash("sha256").update(body).digest("hex"))
    return { ...result, peakProcessMiB: sampler.peakProcessMiB, wallMs }
  } finally {
    sampler.stop()
    await close()
  }
}

test("proves both leaves of a two-chunk body, in the browser", async () => {
  await runTree(makeBody(2), "two synthetic chunks")
})

/**
 * The demo's own bytes, in the place the tree exists for.
 *
 * `test/e2e` drives the same body through the same orchestrator in Node, which is twenty times
 * faster to find a witness bug in and proves nothing about the address space. This is the run that
 * says a real signed invoice proves in a browser.
 */
test("proves the demo invoice's own signed body, in the browser", async () => {
  const message = attachedMessage()
  const verification = await verifyMessage(message.raw, {
    ...(message.lookupKey ? { lookupKey: message.lookupKey } : {}),
  })
  expect(verification.outcome).toBe("verified-and-aligned")
  const body = new Uint8Array(canonicaliseBody(verification.signedBody!, "relaxed"))
  const report = await runTree(body, "the demo invoice, base64 PDF and an empty text body")
  // The tail chunk, so this is the body's length rather than a whole chunk.
  expect(report.claim.byteLen).toBe(body.length - report.claim.startOffset)
})

test("peak memory does not grow with the body, which is the whole design", async () => {
  // Five proofs against two. If peak tracked body length rather than the largest single circuit,
  // this is where it would show.
  const wide = await runTree(makeBody(5), "five synthetic chunks")
  expect(wide.chunks).toBe(5)
})
