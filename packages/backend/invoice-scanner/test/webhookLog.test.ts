/**
 * What the scanner says when Bridge posts, since an operator watching the terminal is the only way to
 * see a delivery arrive. One line per delivery, ids and states only.
 */

import { generateKeyPairSync } from "node:crypto"
import { readFileSync } from "node:fs"
import type { AddressInfo } from "node:net"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import express from "express"
import { afterEach, describe, expect, it, vi } from "vitest"

import { WEBHOOK_SIGNATURE_HEADER } from "../src/pay/index.js"
import { createWebhookRouter, type PayoutLedger } from "../src/routes/webhookRouter.js"

const fixture = JSON.parse(
  readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), "fixtures/bridge/deliveredEvents.json"),
    "utf8",
  ),
) as {
  publicKeyPem: string
  intentId: string
  iban: string
  deliveries: { eventId: string; transferId: string; signature: string; rawBody: string }[]
}
const delivery = fixture.deliveries[0]!
const stamped = Number(/t=(\d+)/.exec(delivery.signature)![1]) / 1000

function ledger(known: boolean): PayoutLedger {
  return {
    payout: async () =>
      known
        ? { intentId: fixture.intentId, destination: { iban: fixture.iban }, amount: "1.00" }
        : null,
    record: async () => undefined,
  }
}

async function post(options: {
  publicKey?: string | null
  known?: boolean
  now?: number
  header?: string | null
}): Promise<{ status: number; lines: string[] }> {
  const lines: string[] = []
  const keep = (...args: unknown[]) => void lines.push(args.map(String).join(" "))
  vi.spyOn(console, "info").mockImplementation(keep)
  vi.spyOn(console, "warn").mockImplementation(keep)
  vi.spyOn(console, "error").mockImplementation(keep)
  const app = express()
  app.use(
    "/webhooks",
    createWebhookRouter({
      publicKey: options.publicKey === undefined ? fixture.publicKeyPem : options.publicKey,
      ledger: ledger(options.known ?? false),
      now: () => options.now ?? stamped,
    }),
  )
  const server = app.listen(0)
  try {
    const { port } = server.address() as AddressInfo
    const header = options.header === undefined ? delivery.signature : options.header
    const res = await fetch(`http://127.0.0.1:${port}/webhooks/bridge`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(header ? { [WEBHOOK_SIGNATURE_HEADER]: header } : {}),
      },
      body: delivery.rawBody,
    })
    return { status: res.status, lines: lines.filter((l) => l.startsWith("[webhook]")) }
  } finally {
    server.close()
  }
}

afterEach(() => vi.restoreAllMocks())

describe("a Bridge delivery, as the log tells it", () => {
  it("names a missing signature", async () => {
    const { status, lines } = await post({ header: null })
    expect(status).toBe(400)
    expect(lines).toEqual([
      expect.stringMatching(/^\[webhook\] refused \d+ bytes: no signature header$/),
    ])
  })

  it("names a delivery outside the age window, and by how much", async () => {
    const { lines } = await post({ now: stamped + 3600 })
    expect(lines).toEqual([
      expect.stringMatching(/refused \d+ bytes: stamped 3600s ago, outside the 600s window/),
    ])
  })

  it("names a key that is not Bridge's", async () => {
    const other = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({
      type: "spki",
      format: "pem",
    })
    const { lines } = await post({ publicKey: other.toString() })
    expect(lines).toEqual([
      expect.stringMatching(/signature does not verify under the configured key/),
    ])
  })

  it("says so when no key is configured", async () => {
    const { status, lines } = await post({ publicKey: null })
    expect(status).toBe(503)
    expect(lines).toEqual(["[webhook] refused: no webhook key configured"])
  })

  it("logs a verified delivery for a transfer this service did not create, by id and state", async () => {
    const { status, lines } = await post({ known: false })
    expect(status).toBe(200)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain(delivery.eventId)
    expect(lines[0]).toContain(delivery.transferId)
    expect(lines[0]).toMatch(/ignored: not a transfer this service created$/)
  })

  it("logs a verified delivery for its own transfer as recorded", async () => {
    const { status, lines } = await post({ known: true })
    expect(status).toBe(200)
    expect(lines.at(-1)).toMatch(
      new RegExp(`${delivery.transferId} \\S+ recorded, (attested|not attested: .+)$`),
    )
  })

  it("never logs the payee's account", async () => {
    for (const options of [{ known: false }, { known: true }, { header: null }]) {
      const { lines } = await post(options)
      for (const line of lines) expect(line).not.toContain(fixture.iban)
    }
  })
})
