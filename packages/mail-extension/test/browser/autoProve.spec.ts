/**
 * Proving that starts by itself.
 *
 * The reader presses nothing. The extension reads a message — which is what the in-thread card asks
 * for on every invoice it draws — and the proof of it is already running before any payment page
 * exists. Both reading paths are driven here against a real installed extension, with the Gmail tab
 * and the DNS lookup answered inside the worker exactly as `payChain.spec.ts` answers them, so
 * everything between the fetch and the queue is production code.
 *
 * Every assertion about a run is made with ZERO tabs open — `context.pages()` is checked, not
 * assumed — because "it proves while you carry on reading your mail" is the claim.
 */

import { readFileSync } from "node:fs"
import { expect, test } from "@playwright/test"

import { INVOICE } from "../e2e/invoice.ts"
import { printedMessage } from "../e2e/message.ts"
import type { ProofJob } from "../../src/prove/queue/store"
import { clearProvingQueue, loadExtension, stubGmailSession } from "./harness"

const THREADS = Number(process.env.PROVE_THREADS ?? 16)

/** The corpus records, as a resolver would answer them. */
const RECORDS = (
  JSON.parse(readFileSync(new URL("../fixtures/corpus/keys.json", import.meta.url), "utf8")) as {
    records: Record<string, string>
  }
).records

type Extension = Awaited<ReturnType<typeof loadExtension>>

const jobs = (ext: Extension) =>
  ext.worker.evaluate(async () => {
    const index = ((await chrome.storage.local.get("prove.index"))["prove.index"] ?? []) as string[]
    const held = await chrome.storage.local.get(index.map((id) => `prove.job.${id}`))
    return index.map((id) => held[`prove.job.${id}`]).filter(Boolean) as unknown[]
  }) as Promise<ProofJob[]>

/**
 * Waits for the queue to satisfy something, with no tab open, printing each new line.
 *
 * The queue is polled out of the worker rather than watched from a page: a page is the thing this
 * spec exists to do without.
 */
async function until(
  ext: Extension,
  what: string,
  ready: (queue: ProofJob[]) => boolean,
  timeoutMs: number,
): Promise<ProofJob[]> {
  const deadline = Date.now() + timeoutMs
  let last = ""
  while (Date.now() < deadline) {
    const queue = await jobs(ext)
    const line = queue.map((j) => `${j.id} ${j.status} ${j.done}/${j.total} ${j.note}`).join(" | ")
    if (line !== last) {
      console.log(`  [${new Date().toISOString().slice(11, 19)}] ${line || "—"}`)
      last = line
    }
    if (ready(queue)) return queue
    expect(ext.context.pages(), "a tab was open during the run").toHaveLength(0)
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  throw new Error(`the queue never ${what} in ${timeoutMs}ms, last: ${last || "—"}`)
}

/** A read of one message, asked for the way the in-thread card asks for it. */
async function readMessage(ext: Extension, id: string): Promise<void> {
  const page = await ext.context.newPage()
  await page.goto(`chrome-extension://${ext.extensionId}/popup.html`)
  const verdict = (await page.evaluate(
    (id) => chrome.runtime.sendMessage({ type: "VERIFY_MESSAGE", id }),
    id,
  )) as { ok: boolean; data?: { aligned: boolean; amount: { value: string } | null } }
  await page.close()
  expect(verdict.ok, JSON.stringify(verdict)).toBe(true)
  expect(verdict.data?.aligned).toBe(true)
  expect(verdict.data?.amount?.value).toBe(INVOICE.total)
}

test("reading an invoice starts its proof, and it finishes with no payment page open", async () => {
  const message = printedMessage()
  const ext = await loadExtension()
  try {
    await stubGmailSession(ext, [{ id: "read-once", raw: message.raw }], RECORDS)
    await clearProvingQueue(ext)
    // Pinned, the way every other browser run is: this host reports 192 cores and the figures worth
    // comparing are 16-thread ones. `background.spec.ts` covers the worker opening one by itself.
    await ext.worker.evaluate(
      (url) =>
        chrome.offscreen.createDocument({
          url,
          reasons: ["WORKERS" as chrome.offscreen.Reason],
          justification: "auto-proving test",
        }),
      `prove.html?queue=1&threads=${THREADS}`,
    )

    const readAt = Date.now()
    await readMessage(ext, "read-once")
    // Nothing else is asked of the extension from here. No pay page is ever opened.
    for (const page of ext.context.pages()) await page.close()

    const queued = await until(ext, "took the job", (q) => q.length > 0, 30_000)
    const queuedMs = Date.now() - readAt
    expect(queued).toHaveLength(1)
    expect(queued[0].bytes).toBeGreaterThan(0)

    const started = await until(ext, "started", (q) => (q[0]?.total ?? 0) > 0, 5 * 60_000)
    const firstProgressMs = Date.now() - readAt
    expect(started[0].status).toBe("running")

    const settled = await until(
      ext,
      "settled",
      (q) => q[0]?.status === "done" || q[0]?.status === "failed",
      20 * 60_000,
    )
    const doneMs = Date.now() - readAt
    expect(settled[0].status, settled[0].error ?? "").toBe("done")

    // Threads are the whole reason proving is worth doing here, and a change that costs
    // `SharedArrayBuffer` costs every one of them. Recorded by the extension, not by this test.
    const env = (await ext.worker.evaluate(
      async () => (await chrome.storage.local.get("prove.env"))["prove.env"],
    )) as { crossOriginIsolated: boolean; sharedArrayBuffer: boolean; hardwareConcurrency: number }
    expect(env).toMatchObject({ crossOriginIsolated: true, sharedArrayBuffer: true })
    expect(env.hardwareConcurrency).toBeGreaterThan(1)

    console.log(
      JSON.stringify(
        {
          threads: THREADS,
          message: `${message.shape}, ${message.raw.length} bytes`,
          chunks: settled[0].total,
          queuedMs,
          firstProgressMs,
          doneMs,
          storedKiB: Math.round(settled[0].resultBytes / 1024),
        },
        null,
        2,
      ),
    )

    // The proof is where a page would find it, which is how the pay page reattaches to a run it
    // never started.
    const proof = (await ext.worker.evaluate(
      async () =>
        (
          await chrome.storage.local.get("prove.result.read-once")
        )["prove.result.read-once"],
    )) as { leaves: unknown[] } | undefined
    expect(proof?.leaves.length).toBe(settled[0].total)
  } finally {
    await ext.close()
  }
})

test("a scan queues three invoices and leaves the rest of the mailbox alone", async () => {
  const message = printedMessage()
  const ext = await loadExtension()
  try {
    // Five copies of one invoice. Every one of them is aligned and carries a total, so what stops
    // the fourth is the cap and nothing else.
    const inbox = Array.from({ length: 5 }, (_, i) => ({ id: `scanned-${i}`, raw: message.raw }))
    await stubGmailSession(ext, inbox, RECORDS)
    await clearProvingQueue(ext)

    const page = await ext.context.newPage()
    await page.goto(`chrome-extension://${ext.extensionId}/popup.html`)
    const scanAt = Date.now()
    const scan = (await page.evaluate(() =>
      chrome.runtime.sendMessage({ type: "SCAN_START" }),
    )) as { ok: boolean }
    expect(scan.ok).toBe(true)
    for (const open of ext.context.pages()) await open.close()

    // The scan fetches four messages per storage write, so a cap of three has to hold against a
    // batch that checks it in parallel.
    const queue = await until(
      ext,
      "reached the cap",
      (q) => q.length >= 3 && q.some((job) => job.status === "running" && job.total > 0),
      5 * 60_000,
    )
    console.log(`  scan to a running proof: ${Date.now() - scanAt}ms`)

    // Three of five. Which three is up to the order a parallel batch resolves in.
    expect(queue).toHaveLength(3)
    expect(new Set(queue.map((job) => job.id)).size).toBe(3)
    for (const job of queue) expect(inbox.map((m) => m.id)).toContain(job.id)
    // One at a time: bb.js spends every thread on one proof.
    expect(queue.filter((job) => job.status === "running")).toHaveLength(1)

    // The worker opened the document itself. Nothing in this test asked it to.
    expect((await ext.targets()).some((t) => t.url.includes("prove.html"))).toBe(true)
    expect((await ext.targets()).filter((t) => t.type === "page")).toHaveLength(0)
  } finally {
    await ext.close()
  }
})
