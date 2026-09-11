/**
 * The fake Bridge as a server of its own, for a run the browser drives.
 *
 * `run.ts` holds Bridge in its own process because it is both the caller and the clock. A pay-page
 * run has neither: the page presses, the service asks Bridge for a transfer, and the delivery has
 * to arrive at the service the way Bridge's would. So this keeps the same fake at a fixed port,
 * prints what the service and the extension must be built against, and posts one signed delivery
 * per transfer it sees.
 *
 *     pnpm tsx scripts/e2e/bridgeServer.ts --port 8097 --service http://localhost:8093
 *
 * Sandbox only. The signing key is minted per run and published nowhere.
 */

import { writeFileSync } from "node:fs"

import { WEBHOOK_SIGNATURE_HEADER } from "../../src/pay/payout.js"
import { startFakeBridge } from "./fakeBridge.js"

const arg = (name: string, fallback?: string): string => {
  const at = process.argv.indexOf(`--${name}`)
  const value = at >= 0 ? process.argv[at + 1] : undefined
  if (!value && fallback === undefined) throw new Error(`--${name} is required`)
  return value ?? fallback!
}

const service = arg("service", "http://localhost:8093")
const out = arg("out", "/tmp/fake-bridge.json")
const apiKey = arg("api-key", "e2e-bridge-key")

const bridge = await startFakeBridge({ apiKey })
writeFileSync(
  out,
  `${JSON.stringify({ origin: bridge.origin, apiKey, webhookPublicKey: bridge.webhookPublicKey }, null, 2)}\n`,
)
console.log(`fake bridge at ${bridge.origin}, delivering to ${service}`)
console.log(`key and origin written to ${out}`)
console.log(bridge.webhookPublicKey)

/** One delivery per transfer, once it exists. The service refuses anything it did not create. */
const delivered = new Set<string>()
setInterval(() => {
  void (async () => {
    for (const transfer of bridge.list()) {
      if (delivered.has(transfer.id)) continue
      delivered.add(transfer.id)
      const event = bridge.event(transfer.id)
      const answer = await fetch(`${service}/webhooks/bridge`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [WEBHOOK_SIGNATURE_HEADER]: event.signature,
        },
        body: event.rawBody,
      })
      const body = await answer.text()
      console.log(`delivered ${transfer.id}: ${answer.status} ${body.slice(0, 200)}`)
    }
  })().catch((err) => console.error("delivery failed:", err))
}, 1_000)

process.on("SIGINT", () => void bridge.close().then(() => process.exit(0)))
process.on("SIGTERM", () => void bridge.close().then(() => process.exit(0)))
