/**
 * POST /device/revoke — self-revoke a device.
 *
 * Semantically idempotent (re-revoke with a fresh assertion returns 200;
 * COALESCE preserves the original revoked_at), but NOT wire-level
 * idempotent — a literal request replay hits the counter_floor check and
 * returns 401 replay. Clients should treat that 401 as soft-success.
 *
 * Deliberately permissive: does NOT reject on expired or already-revoked
 * devices. The only 403 this endpoint emits is device_not_found.
 */

import { Router, type Request, type Response, type Router as ExpressRouter } from "express"
import { and, eq, sql } from "drizzle-orm"
import { validateRequest } from "../middleware/validation.js"
import { postRevokeSchema } from "../validation/schemas.js"
import { deviceKeys } from "../db/schema.js"
import type { Database } from "../db/index.js"
import { buildRevokeHash } from "../appAttest/clientDataHash.js"
import { verifyAssertion } from "../appAttest/verifyAssertion.js"
import type { NetworkTag } from "../appAttest/constants.js"
import type { ParsedVersion } from "../appAttest/versionCheck.js"
import { enforceVersionFloor, parseVersionHeader } from "./helpers.js"

export interface CreateRevokeRouterOptions {
  appAttestEnabled?: boolean
}

export function createRevokeRouter(
  db: Database,
  network: NetworkTag,
  minAppVersion: ParsedVersion,
  options: CreateRevokeRouterOptions = {},
): ExpressRouter {
  const router = Router()
  const appAttestEnabled = options.appAttestEnabled ?? true

  router.post(
    "/device/revoke",
    validateRequest(postRevokeSchema, "body"),
    async (req: Request, res: Response) => {
      try {
        const { appAttestKeyId, assertion } = req.body as {
          appAttestKeyId: string
          assertion: string
        }

        const parsedVersion = parseVersionHeader(req, res)
        if (!parsedVersion) return

        const clientDataHash = buildRevokeHash({
          network,
          appVersion: parsedVersion.raw,
          appAttestKeyId,
        })

        const outcome = await db.transaction(async (tx) => {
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

          // Intentionally do NOT reject on expired or already-revoked —
          // a fresh re-revoke (with a new assertion) is a valid idempotent
          // no-op.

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

          if (enforceVersionFloor(parsedVersion, minAppVersion, res)) {
            throw new RouterResponseAlreadySent()
          }

          if (parsedCounter <= device.counterFloor) {
            return { status: 401, body: { error: "replay" } }
          }

          await tx
            .update(deviceKeys)
            .set({
              // COALESCE preserves the original revoked_at on a re-revoke
              // so we can still report "revoked since X" correctly.
              revokedAt: sql`COALESCE(${deviceKeys.revokedAt}, NOW())`,
              counterFloor: parsedCounter,
            })
            .where(eq(deviceKeys.id, device.id))

          return { status: 200, body: { ok: true } }
        })

        res.status(outcome.status).json(outcome.body)
      } catch (err) {
        if (err instanceof RouterResponseAlreadySent) return
        console.error("[POST /device/revoke] error:", err)
        if (!res.headersSent) {
          res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
        }
      }
    },
  )

  return router
}

class RouterResponseAlreadySent extends Error {
  constructor() {
    super("response-already-sent")
    this.name = "RouterResponseAlreadySent"
  }
}
