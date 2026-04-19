/**
 * POST /v2/transfer — announce a transfer via App Attest assertion.
 *
 * See PRIVACY_REFACTOR_PLAN_V2.md §4.2. Whole flow runs inside one Postgres
 * transaction; the per-key row lock in step 3 is what makes the rate-limit
 * check in step 8 strictly correct (not approximate) under concurrency.
 */

import { Router, type Request, type Response, type Router as ExpressRouter } from "express"
import rateLimit from "express-rate-limit"
import { and, eq, sql } from "drizzle-orm"
import { validateRequest } from "../../middleware/validation.js"
import { postV2TransferSchema } from "../../validation/schemasV2.js"
import { deviceKeysV2, transferEventsV2 } from "../../db/schema.js"
import type { Database } from "../../db/index.js"
import { buildTransferHash } from "../../appAttest/clientDataHash.js"
import { verifyAssertion } from "../../appAttest/verifyAssertion.js"
import type { NetworkTag } from "../../appAttest/constants.js"
import type { ParsedVersion } from "../../appAttest/versionCheck.js"
import { enforceVersionFloor, parseVersionHeader } from "./helpers.js"

export interface CreateV2TransferRouterOptions {
  rateLimit?: boolean
  appAttestEnabled?: boolean
}

export function createV2TransferRouter(
  db: Database,
  network: NetworkTag,
  minAppVersion: ParsedVersion,
  options: CreateV2TransferRouterOptions = {},
): ExpressRouter {
  const router = Router()
  const appAttestEnabled = options.appAttestEnabled ?? true

  // Outer per-IP rate limit (§8.1). The strict per-key rate limit lives
  // inline in the transaction (§8.2).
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
    validateRequest(postV2TransferSchema, "body"),
    async (req: Request, res: Response) => {
      try {
        const { appAttestKeyId, recipientHash, encryptedSender, assertion } = req.body as {
          appAttestKeyId: string
          recipientHash: string
          encryptedSender: string
          assertion: string
        }

        // Step 1 (§4.2): parse X-App-Version.
        const parsedVersion = parseVersionHeader(req, res)
        if (!parsedVersion) return

        // Step 2 (§4.2): compute clientDataHash.
        const clientDataHash = buildTransferHash({
          network,
          appVersion: parsedVersion.raw,
          recipientHash,
          encryptedSender,
        })

        // Transaction: steps 3–11.
        const outcome = await db.transaction(async (tx) => {
          // Step 3: SELECT ... FOR UPDATE. Locks the device row for this txn;
          // serializes all concurrent /v2/transfer + /v2/device/revoke for
          // this key.
          const rows = await tx
            .select()
            .from(deviceKeysV2)
            .where(
              and(
                eq(deviceKeysV2.network, network),
                eq(deviceKeysV2.appAttestKeyId, appAttestKeyId),
              ),
            )
            .for("update")
            .limit(1)

          if (rows.length === 0) {
            return { status: 403, body: { error: "device_not_found" } }
          }
          const device = rows[0]

          // Step 4: liveness.
          if (device.revokedAt !== null) {
            return { status: 403, body: { error: "revoked" } }
          }
          if (device.expiresAt.getTime() < Date.now()) {
            return { status: 403, body: { error: "re_attest_required" } }
          }

          // Step 5: pure assertion verification (§B.4). In stubbed mode, skip
          // crypto but still extract the counter from authenticatorData so
          // the monotonic check can run.
          let parsedCounter: number
          if (appAttestEnabled) {
            const verdict = verifyAssertion(assertion, clientDataHash, device.attestedPublicKey)
            if (!verdict.valid) {
              return { status: 401, body: { error: "bad_signature", reason: verdict.reason } }
            }
            parsedCounter = verdict.counter
          } else {
            // Dev stub: allow anything; use floor + 1 for the counter so
            // monotonicity advances naturally.
            parsedCounter = device.counterFloor + 1
          }

          // Step 6: version floor — only reachable if assertion verified.
          if (enforceVersionFloor(parsedVersion, minAppVersion, res)) {
            throw new RouterResponseAlreadySent()
          }

          // Step 7: counter monotonicity.
          if (parsedCounter <= device.counterFloor) {
            return { status: 401, body: { error: "replay" } }
          }

          // Step 8: three-tier sliding-window rate limits (§8.2) under the
          // per-key row lock, so counts are authoritative.
          const rateResult = await tx.execute(
            sql`
              SELECT
                COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '30 seconds') AS w_30s,
                COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '1 hour')    AS w_1h,
                COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '1 day')     AS w_1d
              FROM transfer_events_v2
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

          // Step 9: insert. The (network, app_attest_key_id, counter) UNIQUE
          // constraint is belt-and-suspenders; uniqueness violations here are
          // bugs, not normal dedup, and should surface as 401 (replay).
          await tx.insert(transferEventsV2).values({
            network,
            appAttestKeyId,
            recipientHash,
            encryptedSender,
            assertion,
            counter: parsedCounter,
          })

          // Step 10: advance the counter floor. Monotonicity already checked
          // in step 7 under the lock, so a plain UPDATE is enough.
          await tx
            .update(deviceKeysV2)
            .set({ counterFloor: parsedCounter })
            .where(eq(deviceKeysV2.id, device.id))

          return { status: 201, body: { ok: true } }
        })

        res.status(outcome.status).json(outcome.body)
      } catch (err) {
        if (err instanceof RouterResponseAlreadySent) return
        console.error("[POST /v2/transfer] error:", err)
        if (!res.headersSent) {
          res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
        }
      }
    },
  )

  return router
}

/**
 * Marker exception: we already wrote a non-2xx response inside the Drizzle
 * transaction callback (e.g. via `enforceVersionFloor`), and we want the
 * surrounding transaction to roll back. Throwing aborts the transaction and
 * the outer catch swallows this specific error without re-sending.
 */
class RouterResponseAlreadySent extends Error {
  constructor() {
    super("response-already-sent")
    this.name = "RouterResponseAlreadySent"
  }
}
