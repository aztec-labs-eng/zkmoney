/**
 * The payout rail: a transfer that funds one IBAN, and the signed webhook that says so.
 *
 * DUE issues a funding address per transfer and signs a `transfer.status_changed` event carrying
 * both the address and the destination IBAN. The extension has no URL, so `packages/backend/
 * due-sink` catches the delivery and hands the bytes back untouched; everything downstream verifies
 * Ed25519 itself before reading one of them.
 *
 * Two ways to reach a delivery, and the harness says which one it took every time.
 *
 * LIVE. `E2E_DUE_SINK_URL`, `E2E_DUE_TRANSFER_ID` and `E2E_DUE_KEY_PEM` point at a sink behind a
 * tunnel, a transfer a human created in the DUE dashboard, and the PEM DUE published for that
 * webhook endpoint. Nothing here creates the transfer: DUE's transfer API needs an account, a
 * quote and a recipient, and a client written against documentation nobody here can run would be a
 * guess wearing a function signature. Creating it is the human's step; catching it is this one's.
 *
 * STAND-IN. With no credentials the harness starts the real sink on a loopback port and delivers a
 * body it signs with the committed `testKey.INSECURE.pem`. The BODY is not invented: it is the
 * crypto-funded transfer object captured from the DUE sandbox in
 * `packages/backend/invoice-scanner/test/fixtures/due/deliveredEvents.json`, in a real delivery's
 * envelope. The one substitution is who holds the signing key, and the run prints that in capitals
 * rather than letting a reader assume DUE signed it.
 *
 * Why a stand-in exists at all: the sandbox's crypto-funded transfers were captured at
 * `awaiting_funds` and no webhook fired for one, so the only DUE-signed deliveries on file fund a
 * bank account and carry no address for the circuit to pin. A live crypto delivery closes this;
 * see README.
 */

import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { createPublicKey, sign as signBytes } from "node:crypto"

import { createDueSink, SIGNATURE_HEADER, type DueSink } from "../../../backend/due-sink/sink.ts"
import { INVOICE } from "./invoice.ts"

const HERE = dirname(fileURLToPath(import.meta.url))
const CAPTURED = resolve(
  HERE,
  "../../../backend/invoice-scanner/test/fixtures/due/deliveredEvents.json",
)
const STAND_IN_KEY = resolve(
  HERE,
  "../../../contracts/circuits/duePayoutAttest/test/vectors/testKey.INSECURE.pem",
)

interface Captured {
  origin: string
  capturedAt: string
  publicKeyPem: string
  deliveries: { rawBody: string; signature: string; status?: string }[]
  cryptoTransfers: {
    id: string
    status: string
    destination: { amount?: string; currency?: string; details?: { IBAN?: string } }
    transferInstructions: { kind?: string; details?: { address?: string } }
    /** On the REST form of a transfer and on no delivered event, so it is dropped below. */
    breakdown?: unknown
  }[]
}

/** Something outside this repo is missing, so the step reports SKIP rather than failing the run. */
export class DueUnavailable extends Error {
  constructor(message: string) {
    super(message)
    this.name = "DueUnavailable"
  }
}

export interface DueLeg {
  mode: "live" | "stand-in"
  /** One line saying exactly what a reader is looking at, stand-in included. */
  provenance: string
  sinkUrl: string
  transferId: string
  publicKeyPem: string
  /** What the transfer says it pays, parsed from the body. Never what the proof reads. */
  says: { amount?: string; currency?: string; iban?: string; fundingAddress?: string }
  close: () => Promise<void>
}

const env = (name: string): string | null => {
  const value = process.env[name]?.trim()
  return value ? value : null
}

/** A PEM either inline or on disk, because an env var carrying newlines is its own bug report. */
function readPem(value: string): string {
  if (value.includes("BEGIN")) return value.replace(/\\n/g, "\n")
  try {
    return readFileSync(value, "utf8")
  } catch {
    throw new DueUnavailable(`E2E_DUE_KEY_PEM names no readable file: ${value}`)
  }
}

export async function openDueLeg(): Promise<DueLeg> {
  const sinkUrl = env("E2E_DUE_SINK_URL")
  const transferId = env("E2E_DUE_TRANSFER_ID")
  const key = env("E2E_DUE_KEY_PEM")
  if (sinkUrl && transferId && key) return live(sinkUrl, transferId, readPem(key))
  if (sinkUrl || transferId || key) {
    throw new DueUnavailable(
      "live DUE needs all three of E2E_DUE_SINK_URL, E2E_DUE_TRANSFER_ID and E2E_DUE_KEY_PEM",
    )
  }
  return standIn()
}

async function live(sinkUrl: string, transferId: string, publicKeyPem: string): Promise<DueLeg> {
  const base = sinkUrl.replace(/\/+$/, "")
  const health = await fetch(`${base}/health`).catch((error: unknown) => {
    throw new DueUnavailable(`the sink at ${base} is unreachable: ${String(error)}`)
  })
  if (!health.ok) throw new DueUnavailable(`the sink at ${base} answered HTTP ${health.status}`)
  return {
    mode: "live",
    provenance: `DUE signed it; caught at ${base}, transfer ${transferId}`,
    sinkUrl: base,
    transferId,
    publicKeyPem,
    says: {},
    close: async () => {},
  }
}

/**
 * The captured crypto transfer, checked against the invoice rather than edited to fit it. A
 * capture that stops paying this invoice fails here, which is the honest failure: the fixture and
 * the demo have drifted apart.
 */
function transferForInvoice(captured: Captured) {
  const found = captured.cryptoTransfers.find(
    (transfer) =>
      transfer.destination.details?.IBAN === INVOICE.iban &&
      transfer.destination.amount === INVOICE.total &&
      transfer.destination.currency === INVOICE.currency,
  )
  if (!found) {
    throw new Error(
      `no captured DUE transfer pays ${INVOICE.total} ${INVOICE.currency} to ${INVOICE.iban}`,
    )
  }
  return found
}

async function standIn(): Promise<DueLeg> {
  const captured = JSON.parse(readFileSync(CAPTURED, "utf8")) as Captured
  // `breakdown` is on the REST form and on no delivered event, so a body carrying it would not be
  // the shape DUE posts.
  const { breakdown: _dropped, ...transfer } = transferForInvoice(captured)
  const envelope = JSON.parse(captured.deliveries[0]!.rawBody) as Record<string, unknown>
  const rawBody = JSON.stringify({ ...envelope, data: transfer })

  const privateKey = readFileSync(STAND_IN_KEY, "utf8")
  const publicKeyPem = createPublicKey(privateKey)
    .export({ format: "pem", type: "spki" })
    .toString()
  const signature = signBytes(null, Buffer.from(rawBody, "utf8"), privateKey).toString("hex")

  const sink: DueSink = createDueSink()
  await new Promise<void>((listening) => sink.server.listen(0, "127.0.0.1", listening))
  const sinkUrl = `http://127.0.0.1:${sink.port()}`

  const delivered = await fetch(`${sinkUrl}/webhooks/due`, {
    method: "POST",
    headers: { "content-type": "application/json", [SIGNATURE_HEADER]: signature },
    body: rawBody,
  })
  if (!delivered.ok) throw new Error(`the sink refused the delivery: HTTP ${delivered.status}`)

  return {
    mode: "stand-in",
    provenance:
      `SIGNED HERE, NOT BY DUE. The transfer object is the one captured from ${captured.origin} ` +
      `on ${captured.capturedAt}; the envelope is a real delivery's; the key is the committed ` +
      `testKey.INSECURE.pem. No money moved.`,
    sinkUrl,
    transferId: transfer.id,
    publicKeyPem,
    says: {
      amount: transfer.destination.amount,
      currency: transfer.destination.currency,
      iban: transfer.destination.details?.IBAN,
      fundingAddress: transfer.transferInstructions.details?.address,
    },
    close: () => sink.close(),
  }
}
