/**
 * The sink, against bytes DUE really signed.
 *
 * One property matters and the rest is plumbing: a delivery that goes in comes out byte-identical,
 * signature included. The proof is over the bytes DUE signed, so a sink that normalises whitespace,
 * re-serialises JSON or trims a header has destroyed the thing it exists to carry - and the way to
 * catch that is not to compare strings but to verify the signature again on the way out.
 */

import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it } from "vitest"

import {
  MAX_BODY_BYTES,
  MAX_DELIVERIES,
  SIGNATURE_HEADER,
  createDueSink,
} from "../../due-sink/sink.js"
import { verifyDueWebhook } from "../src/pay/dueAttestation.js"

const captured = JSON.parse(
  readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), "fixtures/due/deliveredEvents.json"),
    "utf-8",
  ),
) as {
  publicKeyPem: string
  transferId: string
  deliveries: { signature: string; rawBody: string }[]
}

interface Running {
  sink: ReturnType<typeof createDueSink>
  base: string
}

let running: Running | null = null

async function start(): Promise<Running> {
  const sink = createDueSink()
  await new Promise<void>((done) => sink.server.listen(0, "127.0.0.1", done))
  running = { sink, base: `http://127.0.0.1:${sink.port()}` }
  return running
}

afterEach(async () => {
  await running?.sink.close()
  running = null
})

const deliver = (base: string, rawBody: string, signature?: string) =>
  fetch(`${base}/webhooks/due`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(signature ? { [SIGNATURE_HEADER]: signature } : {}),
    },
    body: rawBody,
  })

const read = async (base: string, transferId: string) => {
  const response = await fetch(`${base}/deliveries/${transferId}`)
  return { status: response.status, body: (await response.json()) as { deliveries?: unknown[] } }
}

describe("the DUE sink", () => {
  it("hands back bytes that still verify under DUE's key", async () => {
    const { base } = await start()
    for (const delivery of captured.deliveries) {
      expect((await deliver(base, delivery.rawBody, delivery.signature)).status).toBe(200)
    }

    const { body } = await read(base, captured.transferId)
    const served = body.deliveries as { rawBody: string; signature: string }[]
    expect(served).toHaveLength(captured.deliveries.length)
    for (const delivery of served) {
      expect(
        verifyDueWebhook({
          rawBody: delivery.rawBody,
          header: delivery.signature,
          publicKey: captured.publicKeyPem,
        }),
      ).toBe(true)
    }
  })

  it("returns the newest delivery first, so a poller reads the latest status", async () => {
    const { base } = await start()
    for (const delivery of captured.deliveries)
      await deliver(base, delivery.rawBody, delivery.signature)

    const { body } = await read(base, captured.transferId)
    const served = body.deliveries as { rawBody: string }[]
    expect(served[0]!.rawBody).toBe(captured.deliveries.at(-1)!.rawBody)
  })

  it("matches a transfer id as a literal, with no parser in the way", async () => {
    const { base } = await start()
    const delivery = captured.deliveries[0]!
    await deliver(base, delivery.rawBody, delivery.signature)

    expect((await read(base, captured.transferId)).body.deliveries).toHaveLength(1)
    expect((await read(base, "tf_someone_else")).body.deliveries).toHaveLength(0)
  })

  it("stores a delivery whose signature header is missing rather than dropping it", async () => {
    // Nothing here judges a delivery. An unsigned blob is served and refused by the verifier.
    const { base } = await start()
    await deliver(base, captured.deliveries[0]!.rawBody)

    const served = (await read(base, captured.transferId)).body.deliveries as {
      signature: string | null
    }[]
    expect(served[0]!.signature).toBeNull()
  })

  it("refuses a lookup that is not a transfer id", async () => {
    const { base } = await start()
    expect((await read(base, "..%2Fetc")).status).toBe(400)
  })

  it("drops a body over its limit rather than buffering it", async () => {
    const { base } = await start()
    const response = await deliver(base, "x".repeat(MAX_BODY_BYTES + 1))
    expect(response.status).toBe(413)
    expect((await read(base, captured.transferId)).body.deliveries).toHaveLength(0)
  })

  it("keeps the store bounded, oldest first off the back", async () => {
    const { base, sink } = await start()
    const body = captured.deliveries[0]!.rawBody
    for (let i = 0; i < MAX_DELIVERIES + 3; i++) await deliver(base, body)
    expect(sink.deliveries()).toHaveLength(MAX_DELIVERIES)
  })
})
