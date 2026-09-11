/**
 * Bridge's side of the conversation.
 *
 *   POST /webhooks/bridge
 *
 * Every transfer this service creates is followed by events from Bridge, and one of them is not
 * merely a notification: the `transfer` event is a **signed statement** that a given deposit
 * address funds a transfer carrying our reference. That is the only evidence tying an on-chain
 * address to a bank account, so it is parsed, verified and kept - see `pay/payoutAttestation.ts`
 * for what it proves and what it does not.
 *
 * Three things this endpoint gets right or gets nothing:
 *
 * **Raw bytes.** `express.raw` holds the body exactly as delivered. A JSON body parser here would
 * re-serialise the payload and every signature would fail, so the mount order matters and the type
 * is pinned rather than inherited.
 *
 * **The signature is the whole credential.** There is no tenant gate: Bridge holds none. An
 * unverified body is discarded before it is parsed, so nothing downstream ever sees an event this
 * service could not attribute.
 *
 * **200 on anything already handled.** Bridge retries on a non-2xx, so a duplicate delivery, an
 * event category this service does not act on, and a transfer it does not recognise all answer 200
 * with a reason. Only a signature failure is a 4xx, because that one should never be retried, and
 * only a store failure is a 5xx, because that one should.
 */

import { raw, Router } from "express"

import { respondHttpError } from "../httpError.js"
import {
  verifyAttestation,
  webhookRefusal,
  AttestationRefused,
  WEBHOOK_SIGNATURE_HEADER,
  type Attestation,
  type PayoutDestination,
  type SignedWebhook,
  type TransferEvent,
} from "../pay/index.js"

/** Bridge's payload is small; this only keeps an unsigned body from being worth uploading. */
const MAX_EVENT_BYTES = 256 * 1024

/** What a transfer's progress is recorded against. Written only from a verified event. */
export interface PayoutLedger {
  /** The payout this transfer belongs to, or null when the transfer is not one of ours. */
  payout(
    transferId: string,
  ): Promise<{ intentId: string; destination: PayoutDestination; amount: string } | null>
  /** Idempotent by `eventId`: Bridge redelivers, and a redelivery must not change anything twice. */
  record(entry: {
    eventId: string
    transferId: string
    state: string
    attestation: Attestation | null
    reason: string | null
    /** The delivery as Bridge signed it, so a page can prove over the same bytes. */
    webhook: SignedWebhook
  }): Promise<void>
}

export interface WebhookRouterDeps {
  /** PEM Bridge signs with. Absent means the endpoint refuses everything rather than trusting it. */
  publicKey: string | null
  ledger: PayoutLedger
  now?: () => number
}

export function createWebhookRouter(deps: WebhookRouterDeps): Router {
  const router = Router()
  const now = deps.now ?? (() => Math.floor(Date.now() / 1000))

  router.post("/bridge", raw({ type: () => true, limit: MAX_EVENT_BYTES }), async (req, res) => {
    try {
      if (!deps.publicKey) {
        console.warn("[webhook] refused: no webhook key configured")
        res.status(503).json({ error: "no webhook key configured" })
        return
      }

      const rawBody = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : ""
      const signature = req.header(WEBHOOK_SIGNATURE_HEADER)
      const refused = rawBody
        ? webhookRefusal({
            rawBody,
            header: signature,
            publicKey: deps.publicKey,
            nowSeconds: now(),
          })
        : "empty body"
      if (refused) {
        console.warn(`[webhook] refused ${rawBody.length} bytes: ${refused}`)
        // Never retried, and deliberately not descriptive: an unverified sender learns nothing.
        res.status(400).json({ error: "bad signature" })
        return
      }

      const event = JSON.parse(rawBody) as TransferEvent
      const eventId = event.event_id ?? ""
      const transferId = event.event_object?.id ?? ""
      const state = event.event_object?.state ?? "unknown"
      // Ids and states only: the body names the payee and their account.
      const what = `${eventId || "no event id"} ${event.event_category ?? "?"}.${
        event.event_type ?? "?"
      }`
      if (event.event_category !== "transfer" || !eventId || !transferId) {
        console.info(`[webhook] ${what} ignored: not a transfer event`)
        res.json({ ok: true, ignored: "not a transfer event" })
        return
      }

      const payout = await deps.ledger.payout(transferId)
      if (!payout) {
        // Another integration's transfer, or one from before this store was reset. Not an error.
        console.info(
          `[webhook] ${what} ${transferId} ${state} ignored: not a transfer this service created`,
        )
        res.json({ ok: true, ignored: "unknown transfer" })
        return
      }

      // The signed statement, checked against what we asked Bridge for. A failure here is a real
      // disagreement about where the money goes, so it is recorded rather than dropped.
      let attestation: Attestation | null = null
      let reason: string | null = null
      try {
        attestation = verifyAttestation({
          webhook: { rawBody, signature: signature! },
          bridgePublicKey: deps.publicKey,
          intentId: payout.intentId,
          destination: payout.destination,
          transferId,
          amount: payout.amount,
          nowSeconds: now(),
        })
      } catch (err) {
        if (!(err instanceof AttestationRefused)) throw err
        reason = err.message
        console.error(`[webhook] ${transferId} does not attest its own payout:`, err.message)
      }

      await deps.ledger.record({
        eventId,
        transferId,
        state,
        attestation,
        reason,
        webhook: { rawBody, signature: signature! },
      })
      console.info(
        `[webhook] ${what} ${transferId} ${state} recorded, ${
          attestation ? "attested" : `not attested: ${reason}`
        }`,
      )
      res.json({ ok: true, transferId, state, attested: attestation !== null })
    } catch (err) {
      respondHttpError(res, err, "webhook")
    }
  })

  return router
}
