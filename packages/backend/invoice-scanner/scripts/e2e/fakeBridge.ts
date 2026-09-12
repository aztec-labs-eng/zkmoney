/**
 * Bridge, faked at the network boundary.
 *
 * The service's own `HttpBridgeApi` runs unchanged against this — the API key header, the
 * idempotency keys, the create-then-re-read of a transfer, the JSON shapes — so what is faked is
 * the account nobody has, not the code that talks to it. It also holds the webhook signing key,
 * because signing the transfer statement is Bridge's half of the payout attestation and a run that
 * signed it from anywhere else would be attesting to itself.
 *
 * Every call is recorded. What a run asserts about the bank route is what this server was asked.
 */

import { createHash, createSign, generateKeyPairSync, type KeyObject } from "node:crypto"
import type { AddressInfo } from "node:net"

import express, { type Express } from "express"

import { webhookDigest, webhookPreimage } from "../../src/pay/payout.js"

export interface BridgeCall {
  method: string
  path: string
  apiKey: string | null
  idempotencyKey: string | null
  body: unknown
}

interface StoredTransfer {
  id: string
  state: string
  /** Epoch ms. Bridge fixes the transfer's rate here, and a claim is held to a window from it. */
  createdAt: number
  amount: string
  clientReferenceId: string
  externalAccountId: string
  toAddress: string
  sourceCurrency: string
}

export interface FakeBridge {
  origin: string
  /** PEM the service verifies webhook signatures against. */
  webhookPublicKey: string
  calls: BridgeCall[]
  transfer(id: string): StoredTransfer | null
  /** Every transfer created so far, oldest first. A driver outside this process watches it. */
  list(): StoredTransfer[]
  /** Backdate a transfer, so a run can show the freshness window refusing a stale one. */
  age(transferId: string, seconds: number): void
  /**
   * One signed event, exactly as Bridge would deliver it: the bytes, and the header over them.
   * `mutate` is how a run shows a check is not vacuous.
   */
  event(
    transferId: string,
    options?: { eventId?: string; mutate?: (body: Record<string, unknown>) => void },
  ): { rawBody: string; signature: string }
  close(): Promise<void>
}

/** A deposit address is 20 bytes Bridge picked. Derived from the transfer so a re-read agrees. */
const depositAddressFor = (id: string): string =>
  `0x${createHash("sha256").update(`deposit:${id}`).digest("hex").slice(0, 40)}`

function signEvent(key: KeyObject, rawBody: string): string {
  const stamp = String(Date.now())
  const signature = createSign("RSA-SHA256")
    .update(webhookDigest(webhookPreimage(stamp, rawBody)))
    .sign(key)
    .toString("base64")
  return `t=${stamp},v0=${signature}`
}

export async function startFakeBridge(options: { apiKey: string }): Promise<FakeBridge> {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
  const calls: BridgeCall[] = []
  const accounts = new Map<string, { ownerName: string; iban: string }>()
  const transfers = new Map<string, StoredTransfer>()

  const app: Express = express()
  app.use(express.json())
  app.use((req, _res, next) => {
    calls.push({
      method: req.method,
      path: req.path,
      apiKey: req.header("Api-Key") ?? null,
      idempotencyKey: req.header("Idempotency-Key") ?? null,
      body: req.body,
    })
    next()
  })
  // The credential Bridge checks first. A run that forgot it would otherwise pass here and fail
  // only against the real API.
  app.use((req, res, next) => {
    if (req.header("Api-Key") !== options.apiKey) {
      res.status(401).json({ error: "bad api key" })
      return
    }
    next()
  })

  app.post("/customers/:customerId/external_accounts", (req, res) => {
    if (!req.header("Idempotency-Key")) {
      res.status(400).json({ error: "no idempotency key" })
      return
    }
    const body = req.body as { account_owner_name?: string; iban?: { account_number?: string } }
    const id = `ext_${createHash("sha256")
      .update(`${body.iban?.account_number}`)
      .digest("hex")
      .slice(0, 12)}`
    accounts.set(id, {
      ownerName: body.account_owner_name ?? "",
      iban: body.iban?.account_number ?? "",
    })
    // The bank agrees the holder is who the invoice said. The refusal path is exercised where it
    // belongs, in the payout suite; here the point is what happens once it passes.
    res.json({
      id,
      account_verification: {
        match_level: "match",
        validated_account_owner_name: body.account_owner_name,
      },
    })
  })

  // The service reads a filed account back once, and lists them when Bridge says it holds one.
  app.get("/customers/:customerId/external_accounts/:id", (req, res) => {
    const held = accounts.get(String(req.params.id))
    if (!held) {
      res.status(404).json({ code: "not_found" })
      return
    }
    res.json({
      id: req.params.id,
      currency: "eur",
      iban: { last_4: held.iban.slice(-4) },
      account_verification: { match_level: "match", validated_account_owner_name: held.ownerName },
    })
  })

  app.post("/customers/:customerId/external_accounts/:id/reactivate", (req, res) => {
    const held = accounts.get(String(req.params.id))
    if (!held) {
      res.status(404).json({ code: "not_found" })
      return
    }
    res.json({ id: req.params.id, active: true, currency: "eur" })
  })

  app.get("/customers/:customerId/external_accounts", (_req, res) => {
    res.json({
      data: [...accounts].map(([id, held]) => ({
        id,
        currency: "eur",
        iban: { last_4: held.iban.slice(-4) },
        account_verification: { match_level: "match" },
      })),
    })
  })

  app.post("/transfers", (req, res) => {
    if (!req.header("Idempotency-Key")) {
      res.status(400).json({ error: "no idempotency key" })
      return
    }
    const body = req.body as {
      client_reference_id?: string
      source?: { currency?: string }
      destination?: { external_account_id?: string; amount?: string }
    }
    const id = `tr_${createHash("sha256")
      .update(`${body.client_reference_id}`)
      .digest("hex")
      .slice(0, 12)}`
    const stored: StoredTransfer = {
      id,
      state: "awaiting_funds",
      createdAt: Date.now(),
      amount: body.destination?.amount ?? "",
      clientReferenceId: body.client_reference_id ?? "",
      externalAccountId: body.destination?.external_account_id ?? "",
      toAddress: depositAddressFor(id),
      sourceCurrency: body.source?.currency ?? "",
    }
    transfers.set(id, stored)
    res.json(shape(stored))
  })

  app.get("/transfers/:id", (req, res) => {
    const stored = transfers.get(req.params.id!)
    if (!stored) {
      res.status(404).json({ error: "unknown transfer" })
      return
    }
    res.json(shape(stored))
  })

  // A fixed output: the source carries what Bridge computed it needs, one percent over.
  const fund = (amount: string) => (Number(amount) * 1.01 * 1.09).toFixed(2)
  const shape = (t: StoredTransfer) => ({
    id: t.id,
    state: t.state,
    created_at: new Date(t.createdAt).toISOString(),
    client_reference_id: t.clientReferenceId,
    source: { payment_rail: "ethereum", currency: t.sourceCurrency, amount: fund(t.amount) },
    source_deposit_instructions: {
      payment_rail: "ethereum",
      amount: fund(t.amount),
      currency: t.sourceCurrency,
      to_address: t.toAddress,
    },
    destination: {
      payment_rail: "sepa",
      currency: "eur",
      external_account_id: t.externalAccountId,
      amount: t.amount,
    },
    receipt: { exchange_rate: "1.0900" },
  })

  const server = app.listen(0)
  await new Promise((r) => server.once("listening", r))
  const port = (server.address() as AddressInfo).port

  return {
    origin: `http://127.0.0.1:${port}`,
    webhookPublicKey: (publicKey.export({ type: "spki", format: "pem" }) as string).trim(),
    calls,
    transfer: (id) => transfers.get(id) ?? null,
    list: () => [...transfers.values()],
    age(transferId, seconds) {
      const stored = transfers.get(transferId)
      if (!stored) throw new Error(`no transfer ${transferId}`)
      stored.createdAt -= seconds * 1000
    },
    event(transferId, { eventId, mutate } = {}) {
      const stored = transfers.get(transferId)
      if (!stored) throw new Error(`no transfer ${transferId}`)
      const body: Record<string, unknown> = {
        event_id:
          eventId ??
          `evt_${createHash("sha256")
            .update(`${transferId}${Date.now()}`)
            .digest("hex")
            .slice(0, 16)}`,
        event_category: "transfer",
        event_type: "transfer.updated.status_transitioned",
        event_object: shape(stored),
      }
      mutate?.(body)
      const rawBody = JSON.stringify(body)
      return { rawBody, signature: signEvent(privateKey, rawBody) }
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}
