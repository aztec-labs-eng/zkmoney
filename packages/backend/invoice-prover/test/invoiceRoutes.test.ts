/**
 * POST /prove/invoice and GET /prove/invoice/:id, around a tree that does not prove.
 *
 * The cases that matter: the signature is re-verified over the bytes handed over, so a body that
 * is not the one the signature covers is refused before any job exists; the job is the bytes', so
 * asking twice reattaches; and a missing circuit is a 503 with nothing that looks like a result.
 */

import { generateKeyPairSync } from "node:crypto"
import { afterEach, describe, expect, it } from "vitest"

import {
  binaryToBytes,
  canonicalizeBody,
  parseKeyRecord,
  split,
  verifyMessage,
  type KeyLookup,
} from "@obsidion/mail-core"

import createApp from "../app.js"
import { corpusLookup, attached, printed, type QueuedInvoice } from "./harness/demo.js"
import { fakePipeline } from "./harness/fakePipeline.js"
import { testConfig } from "./harness/config.js"
import { withServer } from "./harness/withServer.js"
import { signMessage } from "../../../mail-extension/test/lib/dkim.ts"
import {
  fromOctets,
  serializeMessage,
  type Message,
} from "../../../mail-extension/test/lib/message.ts"

type Job = {
  id: string
  status: string
  done: number
  total: number
  stage: string | null
  error: string | null
  proof: { leaves: unknown[] } | null
}

const post = (base: string, body: unknown, token?: string) =>
  fetch(`${base}/prove/invoice`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  })

const get = (base: string, id: string) => fetch(`${base}/prove/invoice/${id}`)

const request = ({ body, headers, bodyHash }: QueuedInvoice) => ({ body, headers, bodyHash })

async function settled(base: string, id: string): Promise<Job> {
  for (let i = 0; i < 200; i++) {
    const job = (await (await get(base, id)).json()) as Job
    if (job.status === "done" || job.status === "failed") return job
    await new Promise((r) => setTimeout(r, 10))
  }
  throw new Error("the job never settled")
}

let restore: (() => void) | null = null
afterEach(() => {
  restore?.()
  restore = null
})

describe("POST /prove/invoice", () => {
  it("takes the queue's bytes, proves them, and answers the tree", async () => {
    const pipeline = fakePipeline({ progress: { done: 1, total: 2, stage: "proving" } })
    const { app } = createApp(testConfig(), {
      lookupKey: corpusLookup(),
      invoicePipeline: pipeline,
    })
    const invoice = await attached()
    await withServer(app, async (base) => {
      const res = await post(base, request(invoice))
      expect(res.status).toBe(202)
      const job = (await res.json()) as Job
      expect(job.status === "queued" || job.status === "running").toBe(true)
      expect(job.proof).toBeNull()

      const done = await settled(base, job.id)
      expect(done.status).toBe("done")
      expect(done.proof?.leaves).toHaveLength(2)
      expect(done.done).toBe(2)
      expect(done.total).toBe(2)
    })
    expect(pipeline.seen).toHaveLength(1)
    expect(Buffer.from(pipeline.seen[0]!.body).toString("base64")).toBe(invoice.body)
    expect(pipeline.seen[0]!.headers).toBe(invoice.headers)
  })

  it("reattaches a second ask for the same bytes to the job already running", async () => {
    const pipeline = fakePipeline({ hold: true })
    const { app } = createApp(testConfig(), {
      lookupKey: corpusLookup(),
      invoicePipeline: pipeline,
    })
    const invoice = await printed()
    await withServer(app, async (base) => {
      const first = (await (await post(base, request(invoice))).json()) as Job
      const again = await post(base, request(invoice))
      expect(again.status).toBe(200)
      expect(((await again.json()) as Job).id).toBe(first.id)
      pipeline.release()
      expect((await settled(base, first.id)).status).toBe("done")
    })
    expect(pipeline.seen).toHaveLength(1)
  })

  it("refuses a body that is not the one the signature covers, before any job exists", async () => {
    const pipeline = fakePipeline()
    const { app } = createApp(testConfig(), {
      lookupKey: corpusLookup(),
      invoicePipeline: pipeline,
    })
    const invoice = await printed()
    const altered = Buffer.from(invoice.body, "base64")
    altered[10] ^= 1
    await withServer(app, async (base) => {
      const res = await post(base, { ...request(invoice), body: altered.toString("base64") })
      expect(res.status).toBe(422)
      expect(((await res.json()) as { reason: string }).reason).toMatch(/hash|mismatch/)
    })
    expect(pipeline.seen).toHaveLength(0)
  })

  it("refuses a body hash that is not the signature's, naming the field", async () => {
    const { app } = createApp(testConfig(), {
      lookupKey: corpusLookup(),
      invoicePipeline: fakePipeline(),
    })
    const invoice = await printed()
    await withServer(app, async (base) => {
      const res = await post(base, { ...request(invoice), bodyHash: "AAAA" })
      expect(res.status).toBe(409)
      const body = (await res.json()) as { reason: string; field: string }
      expect(body.reason).toBe("anchor_mismatch")
      expect(body.field).toBe("bodyHash")
    })
  })

  it("refuses a signer it cannot resolve rather than proving on the caller's word", async () => {
    const pipeline = fakePipeline()
    // No records: the corpus key is in no DNS, so the lookup finds nothing.
    const { app } = createApp(testConfig(), {
      lookupKey: async () => ({ status: "no-record", reason: "unknown" }),
      invoicePipeline: pipeline,
    })
    const invoice = await printed()
    await withServer(app, async (base) => {
      expect((await post(base, request(invoice))).status).toBe(422)
    })
    expect(pipeline.seen).toHaveLength(0)
  })

  it("refuses a signer whose key the circuit cannot take, before any job exists", async () => {
    const short = await shortKeyInvoice()
    const pipeline = fakePipeline()
    const { app } = createApp(testConfig(), {
      lookupKey: short.lookupKey,
      invoicePipeline: pipeline,
    })
    await withServer(app, async (base) => {
      const res = await post(base, short.request)
      expect(res.status).toBe(422)
      const body = (await res.json()) as { reason: string; error: string }
      expect(body.reason).toBe("key_unsupported")
      expect(body.error).toMatch(/1024-bit RSA/)
      expect(pipeline.seen).toHaveLength(0)
    })
  })

  it("answers 503 with nothing result-shaped when a circuit is not on disk", async () => {
    const { app } = createApp(testConfig(), {
      lookupKey: corpusLookup(),
      invoicePipeline: fakePipeline({ missing: ["leafB64"] }),
    })
    const invoice = await printed()
    await withServer(app, async (base) => {
      const res = await post(base, request(invoice))
      expect(res.status).toBe(503)
      const body = (await res.json()) as Record<string, unknown>
      expect(body.reason).toBe("circuit_unavailable")
      expect(Object.keys(body).sort()).toEqual(["error", "missing", "reason"])
    })
  })

  it("reports a tree that failed, with the reason, and keeps no proof", async () => {
    const { app } = createApp(testConfig(), {
      lookupKey: corpusLookup(),
      invoicePipeline: fakePipeline({ fail: "the seam would not join" }),
    })
    const invoice = await printed()
    await withServer(app, async (base) => {
      const job = (await (await post(base, request(invoice))).json()) as Job
      const failed = await settled(base, job.id)
      expect(failed.status).toBe("failed")
      expect(failed.error).toBe("the seam would not join")
      expect(failed.proof).toBeNull()
    })
  })

  it("fails a tree that outruns the clock", async () => {
    const pipeline = fakePipeline({ hold: true })
    const { app } = createApp(testConfig({ invoiceTimeoutMs: 20 }), {
      lookupKey: corpusLookup(),
      invoicePipeline: pipeline,
    })
    const invoice = await printed()
    await withServer(app, async (base) => {
      const job = (await (await post(base, request(invoice))).json()) as Job
      const failed = await settled(base, job.id)
      expect(failed.status).toBe("failed")
      expect(failed.error).toMatch(/timed out/)
      pipeline.release()
    })
  })

  it("holds the queue to its cap", async () => {
    const pipeline = fakePipeline({ hold: true })
    const { app } = createApp(testConfig({ maxQueuedInvoices: 1 }), {
      lookupKey: corpusLookup(),
      invoicePipeline: pipeline,
    })
    await withServer(app, async (base) => {
      expect((await post(base, request(await printed()))).status).toBe(202)
      const res = await post(base, request(await attached()))
      expect(res.status).toBe(429)
      expect(res.headers.get("retry-after")).not.toBeNull()
      pipeline.release()
    })
  })

  it("answers 404 for a job it does not hold", async () => {
    const { app } = createApp(testConfig(), { invoicePipeline: fakePipeline() })
    await withServer(app, async (base) => {
      expect((await get(base, "nope")).status).toBe(404)
    })
  })

  it("demands the bearer outside test mode, on the poll as well as the post", async () => {
    const { app } = createApp(testConfig({ IS_TEST_MODE: false, authToken: "secret" }), {
      lookupKey: corpusLookup(),
      invoicePipeline: fakePipeline(),
    })
    const invoice = await printed()
    await withServer(app, async (base) => {
      expect((await post(base, request(invoice))).status).toBe(401)
      expect((await get(base, "x")).status).toBe(401)
      expect((await post(base, request(invoice), "secret")).status).toBe(202)
    })
  })
})

/** A verified message under a 1024-bit key, which real mail domains still publish. */
async function shortKeyInvoice(): Promise<{
  request: { body: string; headers: string; bodyHash: string | null }
  lookupKey: KeyLookup
}> {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 1024 })
  const spki = publicKey.export({ type: "spki", format: "der" }).toString("base64")
  const record = parseKeyRecord(`v=DKIM1; k=rsa; p=${spki}`)
  if (!("record" in record)) throw new Error(record.reason)
  const lookupKey: KeyLookup = async () => ({
    status: "found",
    records: [record.record],
    dnssecValidated: false,
  })
  const message: Message = {
    headers: [
      ["From", "Billing <billing@nordwind.example>"],
      ["To", "Accounts <ap@payer.example>"],
      ["Subject", "Invoice NW-0001"],
      ["Date", "Wed, 09 Sep 2026 09:00:00 +0000"],
    ].map(([name, value]) => ({ name: name!, raw: `${name}: ${value}` })),
    body: "Invoice NW-0001\r\nTotal due: EUR 120.00\r\n",
  }
  const field = signMessage(message, {
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    domain: "nordwind.example",
    selector: "s1",
    headers: ["from", "to", "subject", "date"],
  })
  const raw = fromOctets(
    serializeMessage({
      headers: [{ name: "DKIM-Signature", raw: field }, ...message.headers],
      body: message.body,
    }),
  )
  const verification = await verifyMessage(raw, { lookupKey })
  if (!verification.signedBody) throw new Error(`does not verify: ${verification.reason}`)
  const winner = verification.signatures.find((s) => s.outcome === verification.outcome)
  return {
    request: {
      body: Buffer.from(
        binaryToBytes(canonicalizeBody(verification.signedBody, "relaxed")),
      ).toString("base64"),
      headers: split(raw)?.headers ?? "",
      bodyHash: winner?.tags?.bodyHash ?? null,
    },
    lookupKey,
  }
}
