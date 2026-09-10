/**
 * The payout rail: a transfer that funds one account, and the signed webhook that says so.
 *
 * Bridge delivers a `transfer.created` event carrying the deposit address and our own
 * `client_reference_id`, signed over `"{timestamp}.{body}"` under the double digest. The extension
 * has no URL, so `packages/backend/due-sink` catches the delivery and hands the bytes back
 * untouched; everything downstream verifies the signature itself before reading one of them.
 *
 * Two ways to reach a delivery, and the harness says which one it took every time.
 *
 * LIVE. `E2E_BRIDGE_SINK_URL`, `E2E_BRIDGE_TRANSFER_ID`, `E2E_BRIDGE_INTENT_ID` and
 * `E2E_BRIDGE_KEY_PEM` point at a sink behind a tunnel, a transfer the invoice service created for
 * that intent, and the PEM Bridge publishes for the developer account. Nothing here creates the
 * transfer: that is `invoice-scanner`'s `preparePayout`, and the intent id is what it minted.
 *
 * STAND-IN. With no credentials the harness starts the real sink on a loopback port and delivers
 * the page's own stand-in: the event shaped as Bridge delivers it, signed with an RSA key minted for
 * this run. It is the same module the pay page proves over, so what the harness measures is the
 * page's path and not a lookalike. The run prints in capitals that Bridge did not sign it.
 */

import { readFileSync } from "node:fs"

import { createDueSink, SIGNATURE_HEADER, type DueSink } from "../../../backend/due-sink/sink.ts"
import type { PayoutDestination } from "../../src/pay/bridgeWebhook"
import { signStandInDelivery } from "../../src/pay/standInDelivery"

/** Something outside this repo is missing, so the step reports SKIP rather than failing the run. */
export class BridgeUnavailable extends Error {
  constructor(message: string) {
    super(message)
    this.name = "BridgeUnavailable"
  }
}

export interface BridgeLeg {
  mode: "live" | "stand-in"
  /** One line saying exactly what a reader is looking at, stand-in included. */
  provenance: string
  sinkUrl: string
  transferId: string
  intentId: string
  publicKeyPem: string
  /** What the stand-in wrote into the body. Parsed by the harness, never read by a proof. */
  says: { amount?: string; currency?: string; depositAddress?: string }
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
    throw new BridgeUnavailable(`E2E_BRIDGE_KEY_PEM names no readable file: ${value}`)
  }
}

export async function openBridgeLeg(
  destination: PayoutDestination,
  amount: { value: string; currency: string },
): Promise<BridgeLeg> {
  const sinkUrl = env("E2E_BRIDGE_SINK_URL")
  const transferId = env("E2E_BRIDGE_TRANSFER_ID")
  const intentId = env("E2E_BRIDGE_INTENT_ID")
  const key = env("E2E_BRIDGE_KEY_PEM")
  if (sinkUrl && transferId && intentId && key)
    return live(sinkUrl, transferId, intentId, readPem(key))
  if (sinkUrl || transferId || intentId || key) {
    throw new BridgeUnavailable(
      "live Bridge needs all four of E2E_BRIDGE_SINK_URL, E2E_BRIDGE_TRANSFER_ID," +
        " E2E_BRIDGE_INTENT_ID and E2E_BRIDGE_KEY_PEM",
    )
  }
  return standIn(destination, amount)
}

async function live(
  sinkUrl: string,
  transferId: string,
  intentId: string,
  publicKeyPem: string,
): Promise<BridgeLeg> {
  const base = sinkUrl.replace(/\/+$/, "")
  const health = await fetch(`${base}/health`).catch((error: unknown) => {
    throw new BridgeUnavailable(`the sink at ${base} is unreachable: ${String(error)}`)
  })
  if (!health.ok) throw new BridgeUnavailable(`the sink at ${base} answered HTTP ${health.status}`)
  return {
    mode: "live",
    provenance: `Bridge signed it; caught at ${base}, transfer ${transferId}, intent ${intentId}`,
    sinkUrl: base,
    transferId,
    intentId,
    publicKeyPem,
    says: {},
    close: async () => {},
  }
}

async function standIn(
  destination: PayoutDestination,
  amount: { value: string; currency: string },
): Promise<BridgeLeg> {
  const intentId = `e2e-${Date.now().toString(36)}`
  const delivery = await signStandInDelivery({
    intentId,
    destination,
    amount: amount.value,
    currency: amount.currency,
  })

  const sink: DueSink = createDueSink()
  await new Promise<void>((listening) => sink.server.listen(0, "127.0.0.1", listening))
  const sinkUrl = `http://127.0.0.1:${sink.port()}`

  const delivered = await fetch(`${sinkUrl}/webhooks/due`, {
    method: "POST",
    headers: { "content-type": "application/json", [SIGNATURE_HEADER]: delivery.signature },
    body: delivery.rawBody,
  })
  if (!delivered.ok) throw new Error(`the sink refused the delivery: HTTP ${delivered.status}`)

  const event = JSON.parse(delivery.rawBody) as {
    event_object: { amount: string; destination: { currency: string } }
  }
  return {
    mode: "stand-in",
    provenance:
      "SIGNED HERE, NOT BY BRIDGE. The event is the page's own stand-in, shaped as the" +
      " transfer.created delivery the Bridge sandbox makes; the key was minted for this run. No" +
      " money moved.",
    sinkUrl,
    transferId: delivery.transferId,
    intentId,
    publicKeyPem: delivery.publicKeyPem,
    says: {
      amount: event.event_object.amount,
      currency: event.event_object.destination.currency,
      depositAddress: delivery.depositAddress,
    },
    close: () => sink.close(),
  }
}
