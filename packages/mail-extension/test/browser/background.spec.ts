/**
 * Proving that outlives the page that asked for it.
 *
 * The measurement these runs exist for is not speed, it is survival: a proof takes minutes, and the
 * question is whether it finishes with nothing on screen. Every assertion below is made with ZERO
 * tabs open — `context.pages()` is checked, not assumed — and the work happens in an offscreen
 * document, which Chrome gives no lifetime limit when it is opened for `WORKERS`.
 *
 * The service worker stays alive in these runs because Playwright is attached to it, so they do not
 * demonstrate a worker idling out — that needs a run with nothing attached to it. What is
 * demonstrated here is the harder case for the queue: the document is destroyed mid-proof, and the
 * job still finishes.
 */

import { expect, test } from "@playwright/test"
import { createHash } from "node:crypto"
import { encodeBody } from "../../src/prove/offscreen/protocol"
import { CHUNK_BYTES } from "../../src/prove/tree/constants"
import type { ProofJob, StoredProof } from "../../src/prove/queue/store"
import { loadExtension } from "./harness"

const THREADS = Number(process.env.PROVE_THREADS ?? 16)

const makeBody = (chunks: number, tail = 100) =>
  Uint8Array.from({ length: CHUNK_BYTES * (chunks - 1) + tail }, (_, i) => 32 + ((i * 37) % 90))

type Extension = Awaited<ReturnType<typeof loadExtension>>

/** What the worker writes when the pay page presses Prove, minus the Gmail fetch. */
async function seed(ext: Extension, id: string, body: Uint8Array, append = false): Promise<void> {
  await ext.worker.evaluate(
    async ({ id, base64, bytes, append }) => {
      if (!append) {
        const stale = Object.keys(await chrome.storage.local.get(null)).filter((k) =>
          k.startsWith("prove."),
        )
        await chrome.storage.local.remove(stale)
      }
      const index = ((await chrome.storage.local.get("prove.index"))["prove.index"] ??
        []) as string[]
      await chrome.storage.local.set({
        [`prove.body.${id}`]: base64,
        [`prove.job.${id}`]: {
          id,
          status: "queued",
          bytes,
          bodyHash: null,
          done: 0,
          total: 0,
          note: "queued",
          attempts: 0,
          enqueuedAt: Date.now(),
          startedAt: null,
          finishedAt: null,
          beatAt: 0,
          error: null,
          resultBytes: 0,
        },
        "prove.index": [...index.filter((held) => held !== id), id],
      })
      await chrome.alarms.create("prove.resume", { periodInMinutes: 1 })
    },
    { id, base64: encodeBody(body), bytes: body.length, append },
  )
}

const job = (ext: Extension, id: string) =>
  ext.worker.evaluate(
    async (id) =>
      (await chrome.storage.local.get(`prove.job.${id}`))[`prove.job.${id}`] as ProofJob,
    id,
  ) as Promise<ProofJob | undefined>

/** Polls storage from the worker, never from a page: the run has to be watched without a tab. */
async function settle(ext: Extension, id: string, timeoutMs: number): Promise<ProofJob> {
  const deadline = Date.now() + timeoutMs
  let last = ""
  while (Date.now() < deadline) {
    const current = await job(ext, id)
    const line = current
      ? `${current.status} ${current.done}/${current.total} ${current.note}`
      : "—"
    if (line !== last) {
      console.log(`  [${new Date().toISOString().slice(11, 19)}] ${line}`)
      last = line
    }
    if (current?.status === "done" || current?.status === "failed") return current
    expect(ext.context.pages(), "a tab was open during the run").toHaveLength(0)
    await new Promise((resolve) => setTimeout(resolve, 2_000))
  }
  throw new Error(`job ${id} did not settle in ${timeoutMs}ms`)
}

const openDocument = (ext: Extension, query = "") =>
  ext.worker.evaluate(
    (url) =>
      chrome.offscreen.createDocument({
        url,
        reasons: ["WORKERS" as chrome.offscreen.Reason],
        justification: "background proving test",
      }),
    `prove.html?queue=1${query}`,
  )

test("the worker opens the proving document by itself, and a job finishes with no tab open", async () => {
  const ext = await loadExtension()
  try {
    const id = "alarm-path"
    await seed(ext, id, makeBody(1))
    // Nothing else: the alarm is the extension's own watchdog, and this is the path a browser
    // restart takes. Half a minute is the shortest alarm Chrome honours.
    await ext.worker.evaluate(() => chrome.alarms.create("prove.resume", { delayInMinutes: 0.5 }))
    for (const page of ext.context.pages()) await page.close()

    const settled = await settle(ext, id, 10 * 60_000)
    expect(settled.status).toBe("done")
    const targets = await ext.targets()
    expect(
      targets.some((t) => t.type === "background_page" && t.url.includes("prove.html")),
      "the watchdog did not open a proving document",
    ).toBe(true)
    expect(targets.filter((t) => t.type === "page")).toHaveLength(0)
  } finally {
    await ext.close()
  }
})

test("a two-chunk proof runs to the end with every tab closed, and is cached where a page can read it", async () => {
  const ext = await loadExtension()
  try {
    const id = "two-chunks"
    const body = makeBody(2)
    await seed(ext, id, body)
    await openDocument(ext, `&threads=${THREADS}`)
    // The page that asked is gone before the first leaf lands.
    for (const page of ext.context.pages()) await page.close()

    const started = Date.now()
    const settled = await settle(ext, id, 20 * 60_000)
    const wallMs = Date.now() - started
    expect(settled.status, settled.error ?? "").toBe("done")

    const proof = (await ext.worker.evaluate(
      async (id) => (await chrome.storage.local.get(`prove.result.${id}`))[`prove.result.${id}`],
      id,
    )) as StoredProof
    console.log(
      JSON.stringify(
        {
          threads: THREADS,
          chunks: proof.leaves.length,
          timings: proof.timings,
          treeMs: proof.totalMs,
          wallMs,
          storedKiB: Math.round(settled.resultBytes / 1024),
          proofFields: proof.leaves.reduce((n, leaf) => n + leaf.proofFields.length, 0),
        },
        null,
        2,
      ),
    )

    // What the document found where it proves, recorded by the extension itself rather than by the
    // test: without cross-origin isolation there is no `SharedArrayBuffer` and so one thread.
    const env = (await ext.worker.evaluate(
      async () => (await chrome.storage.local.get("prove.env"))["prove.env"],
    )) as { crossOriginIsolated: boolean; hardwareConcurrency: number; blocked: string | null }
    console.log("proving environment:", JSON.stringify(env))
    expect(env).toMatchObject({ crossOriginIsolated: true, sharedArrayBuffer: true, blocked: null })
    expect(env.hardwareConcurrency).toBeGreaterThan(1)

    expect(proof.leaves).toHaveLength(2)
    expect(proof.bodyDigest).toBe(createHash("sha256").update(body).digest("hex"))
    // The whole point of storing it: a page opened after the fact reads the proof, not a summary.
    expect(proof.leaves[0].proofFields).toHaveLength(410)
    expect(settled.resultBytes).toBeGreaterThan(0)

    // And an ordinary extension page can reach it, which is how the pay page reattaches.
    const page = await ext.context.newPage()
    await page.goto(`chrome-extension://${ext.extensionId}/pay.html`)
    const read = await page.evaluate(
      async (id) => (await chrome.storage.local.get(`prove.result.${id}`))[`prove.result.${id}`],
      id,
    )
    expect((read as StoredProof).bodyDigest).toBe(proof.bodyDigest)
  } finally {
    await ext.close()
  }
})

test("a job whose proving document dies mid-proof is picked back up by the watchdog", async () => {
  const ext = await loadExtension()
  try {
    const id = "orphaned"
    await seed(ext, id, makeBody(2))
    await openDocument(ext, `&threads=${THREADS}`)
    for (const page of ext.context.pages()) await page.close()

    // Far enough in that a leaf is under way, then the prover goes away with it.
    await new Promise((resolve) => setTimeout(resolve, 45_000))
    expect((await job(ext, id))?.status).toBe("running")
    await ext.worker.evaluate(() => chrome.offscreen.closeDocument())
    expect((await ext.targets()).some((t) => t.url.includes("prove.html"))).toBe(false)

    // Nothing is asked of the extension from here: the alarm is what notices.
    const settled = await settle(ext, id, 20 * 60_000)
    expect(settled.status, settled.error ?? "").toBe("done")
    // Twice: the run that was killed, and the one the watchdog started.
    expect(settled.attempts).toBeGreaterThanOrEqual(2)
    expect((await ext.targets()).some((t) => t.url.includes("prove.html"))).toBe(true)
  } finally {
    await ext.close()
  }
})

test("works through a queue, one proof at a time, in the order they were asked for", async () => {
  const ext = await loadExtension()
  try {
    await seed(ext, "first", makeBody(1))
    await seed(ext, "second", makeBody(1), true)
    await openDocument(ext, `&threads=${THREADS}`)
    for (const page of ext.context.pages()) await page.close()

    const first = await settle(ext, "first", 15 * 60_000)
    expect(first.status, first.error ?? "").toBe("done")
    const second = await settle(ext, "second", 15 * 60_000)
    expect(second.status, second.error ?? "").toBe("done")
    // One at a time: bb.js spends every thread on one proof, so the second cannot have started
    // before the first was finished.
    expect(second.startedAt!).toBeGreaterThanOrEqual(first.finishedAt!)
    // And one document did both, so the CRS and the thread pool were paid for once.
    const documents = (await ext.targets()).filter((t) => t.url.includes("prove.html"))
    expect(documents).toHaveLength(1)
  } finally {
    await ext.close()
  }
})

/**
 * What proving in the background costs, against proving in a tab.
 *
 * The same bytes, the same thread count, the same browser session, minutes apart. A renderer with no
 * tab could plausibly be given less of the machine, and if it were, "prove it in the background"
 * would be a trade rather than a free win — so it is measured rather than assumed.
 */
test("the same body, proved in a tab and then in the offscreen document", async () => {
  const ext = await loadExtension()
  const body = makeBody(2)
  try {
    const page = await ext.context.newPage()
    await page.goto(`chrome-extension://${ext.extensionId}/prove.html?threads=${THREADS}`)
    const started = Date.now()
    const report = (await page.evaluate(
      async ({ bytes, threads }) => window.invoiceProve.run(Uint8Array.from(bytes), threads),
      { bytes: Array.from(body), threads: THREADS },
    )) as { totalMs: number }
    const inTab = { treeMs: report.totalMs, wallMs: Date.now() - started }
    await page.close()

    await seed(ext, "compared", body)
    await openDocument(ext, `&threads=${THREADS}`)
    for (const open of ext.context.pages()) await open.close()
    const offscreenStarted = Date.now()
    const settled = await settle(ext, "compared", 20 * 60_000)
    expect(settled.status, settled.error ?? "").toBe("done")
    const proof = (await ext.worker.evaluate(
      async (id) => (await chrome.storage.local.get(`prove.result.${id}`))[`prove.result.${id}`],
      "compared",
    )) as StoredProof
    console.log(
      JSON.stringify(
        {
          threads: THREADS,
          inTab,
          offscreen: { treeMs: proof.totalMs, wallMs: Date.now() - offscreenStarted },
          timings: proof.timings,
        },
        null,
        2,
      ),
    )
  } finally {
    await ext.close()
  }
})

/**
 * The largest proof this build can make, across the two limits it has to fit through.
 *
 * `chrome.runtime.sendMessage` carries the finished proof in one message and `chrome.storage.local`
 * keeps it, and neither limit is one a proving run would reach for another quarter of an hour. So the
 * shape is built rather than proved: eleven leaves of `LEAF_PROOF_SIZE` fields, which is the ceiling
 * the escrow's registry admits.
 */
test("an eleven-leaf proof crosses extension messaging and fits in storage", async () => {
  const ext = await loadExtension()
  try {
    const id = "ceiling"
    await ext.worker.evaluate(async (id) => {
      await chrome.storage.local.set({
        [`prove.job.${id}`]: { id, status: "running", attempts: 1, resultBytes: 0 },
        "prove.index": [id],
      })
    }, id)

    const page = await ext.context.newPage()
    await page.goto(`chrome-extension://${ext.extensionId}/pay.html`)
    const written = await page.evaluate(async (id) => {
      const field = `0x${"ab".repeat(32)}`
      const leaves = Array.from({ length: 11 }, (_, index) => ({
        claim: {
          firstIndex: index,
          chunkCount: 1,
          startOffset: index * 13184,
          byteLen: 13184,
          shaStateIn: Array.from({ length: 8 }, () => 1),
          shaStateOut: Array.from({ length: 8 }, () => 2),
          kind: 1,
          bodyDigest: [field, field],
          candChainIn: field,
          candChainOut: field,
          candCount: 3,
          maxMinor: field,
          refStateIn: Array.from({ length: 6 }, () => field),
          refStateOut: Array.from({ length: 6 }, () => field),
          dest: {
            iban: field,
            ibanSplit: false,
            sort: field,
            sortSplit: false,
            account: field,
            accountSplit: false,
          },
          inflateBitIn: 0,
          inflateBitOut: 0,
        },
        proofFields: Array.from({ length: 410 }, () => field),
      }))
      const proof = {
        id,
        bytes: 136_960,
        bodyDigest: "ab".repeat(32),
        leaves,
        keys: {},
        timings: [],
        totalMs: 900_000,
        provedAt: Date.now(),
      }
      const reply = await chrome.runtime.sendMessage({
        channel: "invoice-prove",
        kind: "done",
        id,
        proof,
      })
      const stored = (await chrome.storage.local.get(`prove.result.${id}`))[
        `prove.result.${id}`
      ] as { leaves: unknown[] } | undefined
      return {
        reply,
        sentBytes: JSON.stringify(proof).length,
        storedLeaves: stored?.leaves.length ?? 0,
        usedBytes: await chrome.storage.local.getBytesInUse(null),
        quota: chrome.storage.local.QUOTA_BYTES,
      }
    }, id)
    console.log(JSON.stringify(written, null, 2))

    expect(written.storedLeaves).toBe(11)
    expect(written.usedBytes).toBeLessThan(written.quota)
    expect((await job(ext, id))?.status).toBe("done")
  } finally {
    await ext.close()
  }
})
