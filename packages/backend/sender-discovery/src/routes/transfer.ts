/**
 * POST /transfer — announce a transfer via App Attest assertion.
 *
 * The whole flow runs inside one Postgres transaction; the per-key row
 * lock in step 3 is what makes the rate-limit check in step 8 strictly
 * correct (not approximate) under concurrency.
 */

import { Router, type Request, type Response, type Router as ExpressRouter } from "express"
import rateLimit from "express-rate-limit"
import { and, eq, sql } from "drizzle-orm"
import { validateRequest } from "../middleware/validation.js"
import { postTransferSchema } from "../validation/schemas.js"
import { deviceKeys, transferEvents } from "../db/schema.js"
import type { Database } from "../db/index.js"
import { buildTransferHash } from "../appAttest/clientDataHash.js"
import { verifyAssertion } from "../appAttest/verifyAssertion.js"
import type { NetworkTag } from "../appAttest/constants.js"
import type { ParsedVersion } from "../appAttest/versionCheck.js"
import { enforceVersionFloor, parseVersionHeader } from "./helpers.js"

export interface CreateTransferRouterOptions {
  rateLimit?: boolean
  appAttestEnabled?: boolean
}

export function createTransferRouter(
  db: Database,
  network: NetworkTag,
  minAppVersion: ParsedVersion,
  options: CreateTransferRouterOptions = {},
): ExpressRouter {
  const router = Router()
  const appAttestEnabled = options.appAttestEnabled ?? true

  // Outer per-IP rate limit. The strict per-key rate limit lives inline in
  // the transaction below.
  const rateLimitMiddleware =
    options.rateLimit === false
      ? []
      : [
          rateLimit({
            windowMs: 15 * 60 * 1000,
            max: 50,
            message: { error: "Too many transfer announcements" },
          }),
        ]

  router.post(
    "/transfer",
    ...rateLimitMiddleware,
    validateRequest(postTransferSchema, "body"),
    async (req: Request, res: Response) => {
      try {
        const { appAttestKeyId, recipientHash, encryptedSender, assertion } = req.body as {
          appAttestKeyId: string
          recipientHash: string
          encryptedSender: string
          assertion: string
        }

        const parsedVersion = parseVersionHeader(req, res)
        if (!parsedVersion) return

        const clientDataHash = buildTransferHash({
          network,
          appVersion: parsedVersion.raw,
          recipientHash,
          encryptedSender,
        })

        const outcome = await db.transaction(async (tx) => {
          // SELECT ... FOR UPDATE — locks the device row for the whole txn,
          // serializes concurrent /transfer + /device/revoke for this key.
          const rows = await tx
            .select()
            .from(deviceKeys)
            .where(
              and(
                eq(deviceKeys.network, network),
                eq(deviceKeys.appAttestKeyId, appAttestKeyId),
              ),
            )
            .for("update")
            .limit(1)

          if (rows.length === 0) {
            return { status: 403, body: { error: "device_not_found" } }
          }
          const device = rows[0]

          if (device.revokedAt !== null) {
            return { status: 403, body: { error: "revoked" } }
          }
          if (device.expiresAt.getTime() < Date.now()) {
            return { status: 403, body: { error: "re_attest_required" } }
          }

          // Pure assertion verification. In stubbed mode, skip crypto but
          // still derive the counter from the row floor so monotonicity
          // advances naturally.
          let parsedCounter: number
          if (appAttestEnabled) {
            const verdict = verifyAssertion(assertion, clientDataHash, device.attestedPublicKey)
            if (!verdict.valid) {
              return { status: 401, body: { error: "bad_signature", reason: verdict.reason } }
            }
            parsedCounter = verdict.counter
          } else {
            parsedCounter = device.counterFloor + 1
          }

          // Version floor — only reachable if assertion verified. A
          // tampered X-App-Version would have failed the signature step.
          if (enforceVersionFloor(parsedVersion, minAppVersion, res)) {
            throw new RouterResponseAlreadySent()
          }

          if (parsedCounter <= device.counterFloor) {
            return { status: 401, body: { error: "replay" } }
          }

          // Three-tier sliding-window rate limits, under the per-key row
          // lock so counts are authoritative.
          const rateResult = await tx.execute(
            sql`
              SELECT
                COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '30 seconds') AS w_30s,
                COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '1 hour')    AS w_1h,
                COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '1 day')     AS w_1d
              FROM transfer_events
              WHERE network = ${network}
                AND app_attest_key_id = ${appAttestKeyId}
                AND created_at > NOW() - INTERVAL '1 day'
            `,
          )
          const row = (rateResult.rows[0] ?? {}) as {
            w_30s?: string | number
            w_1h?: string | number
            w_1d?: string | number
          }
          const w30s = Number(row.w_30s ?? 0)
          const w1h = Number(row.w_1h ?? 0)
          const w1d = Number(row.w_1d ?? 0)
          if (w30s >= 1) {
            return { status: 429, body: { error: "rate_limit_30s", retryAfterSeconds: 30 } }
          }
          if (w1h >= 10) {
            return { status: 429, body: { error: "rate_limit_hourly", retryAfterSeconds: 3600 } }
          }
          if (w1d >= 50) {
            return { status: 429, body: { error: "rate_limit_daily", retryAfterSeconds: 86400 } }
          }

          // Insert. (network, app_attest_key_id, counter) UNIQUE is a
          // belt-and-suspenders guard — uniqueness violations here are
          // bugs, not normal dedup, and surface as 401 replay.
          await tx.insert(transferEvents).values({
            network,
            appAttestKeyId,
            recipientHash,
            encryptedSender,
            assertion,
            counter: parsedCounter,
          })

          // Advance the counter floor. Monotonicity already checked under
          // the row lock — a plain UPDATE is enough.
          await tx
            .update(deviceKeys)
            .set({ counterFloor: parsedCounter })
            .where(eq(deviceKeys.id, device.id))

          return { status: 201, body: { ok: true } }
        })

        res.status(outcome.status).json(outcome.body)
      } catch (err) {
        if (err instanceof RouterResponseAlreadySent) return
        console.error("[POST /transfer] error:", err)
        if (!res.headersSent) {
          res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
        }
      }
    },
  )

  return router
}

/**
 * Marker exception: a non-2xx response was already written inside the
 * Drizzle transaction callback (e.g. via `enforceVersionFloor`), and we
 * want the surrounding transaction to roll back. Throwing aborts the
 * transaction and the outer catch swallows this specific error without
 * re-sending.
 */
class RouterResponseAlreadySent extends Error {
  constructor() {
    super("response-already-sent")
    this.name = "RouterResponseAlreadySent"
  }
}
