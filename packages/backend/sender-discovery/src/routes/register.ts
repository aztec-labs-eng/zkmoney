/**
 * POST /register — enroll a device via App Attest.
 *
 * Flow:
 *   1. Zod body validation (middleware).
 *   2. Parse X-App-Version.
 *   3. Idempotent fast-path: if a row exists for (network, appAttestKeyId),
 *      byte-match the submitted attestation against the stored one.
 *      Match → 200 { expiresAt }. Mismatch → 409 key_already_enrolled.
 *      Revoked → 409 revoked.
 *   4. Compute clientDataHash_register.
 *   5. Run verifyAttestation. Failure → 401 bad_signature.
 *   6. Version floor. Below → 426 upgrade_required.
 *   7. INSERT with ON CONFLICT DO NOTHING so concurrent retries race onto
 *      the byte-match fallback instead of a 500 uniqueness error.
 */

import { Router, type Request, type Response, type Router as ExpressRouter } from "express"
import rateLimit from "express-rate-limit"
import { and, eq } from "drizzle-orm"
import { validateRequest } from "../middleware/validation.js"
import { postRegisterSchema } from "../validation/schemas.js"
import { deviceKeys } from "../db/schema.js"
import type { Database } from "../db/index.js"
import { buildRegisterHash } from "../appAttest/clientDataHash.js"
import { verifyAttestation } from "../appAttest/verifyAttestation.js"
import type { AppAttestEnvironment, NetworkTag } from "../appAttest/constants.js"
import type { ParsedVersion } from "../appAttest/versionCheck.js"
import { enforceVersionFloor, parseVersionHeader } from "./helpers.js"

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000

export interface CreateRegisterRouterOptions {
  /** Disable rate limit for integration tests. */
  rateLimit?: boolean
  /** Stub attestation verification (dev-only). Defaults to true in prod. */
  appAttestEnabled?: boolean
}

export function createRegisterRouter(
  db: Database,
  network: NetworkTag,
  minAppVersion: ParsedVersion,
  acceptedEnvironment: AppAttestEnvironment,
  options: CreateRegisterRouterOptions = {},
): ExpressRouter {
  const router = Router()
  const appAttestEnabled = options.appAttestEnabled ?? true

  const rateLimitMiddleware =
    options.rateLimit === false
      ? []
      : [
          rateLimit({
            windowMs: 15 * 60 * 1000,
            max: 10,
            message: { error: "Too many registration requests" },
          }),
        ]

  router.post(
    "/register",
    ...rateLimitMiddleware,
    validateRequest(postRegisterSchema, "body"),
    async (req: Request, res: Response) => {
      try {
        const { appAttestKeyId, attestation } = req.body as {
          appAttestKeyId: string
          attestation: string
        }

        const parsedVersion = parseVersionHeader(req, res)
        if (!parsedVersion) return

        const attestationObject = Buffer.from(attestation, "base64")

        // Idempotent fast-path — sequential retries hit here and return 200
        // without re-verifying. Concurrent retries that race past this
        // lookup are handled after the INSERT via the ON CONFLICT path.
        const existing = await selectDeviceRow(db, network, appAttestKeyId)
        if (existing) {
          respondFromExistingRow(existing, attestationObject, res)
          return
        }

        const clientDataHash = buildRegisterHash({
          network,
          appVersion: parsedVersion.raw,
          appAttestKeyId,
        })

        let attestedPublicKey: Buffer
        let storedAttestationObject: Buffer
        let environment: AppAttestEnvironment
        if (appAttestEnabled) {
          const result = verifyAttestation(attestation, clientDataHash, appAttestKeyId, {
            acceptedEnvironment,
          })
          if (!result.valid) {
            res.status(401).json({ error: "bad_signature", reason: result.reason })
            return
          }
          attestedPublicKey = result.attestedPublicKey
          storedAttestationObject = result.attestationObject
          environment = result.environment
        } else {
          // Stubbed path (dev/test): synthetic pubkey, raw attestation bytes.
          attestedPublicKey = Buffer.alloc(65)
          storedAttestationObject = attestationObject
          environment = acceptedEnvironment
        }

        // Version floor check — runs AFTER signature verify so a tampered
        // header returns 401 (not 426).
        if (enforceVersionFloor(parsedVersion, minAppVersion, res)) return

        const now = new Date()
        const expiresAt = new Date(now.getTime() + THIRTY_DAYS_MS)
        const inserted = await db
          .insert(deviceKeys)
          .values({
            network,
            appAttestKeyId,
            attestedPublicKey,
            attestationObject: storedAttestationObject,
            environment,
            counterFloor: 0,
            attestedAt: now,
            expiresAt,
            revokedAt: null,
          })
          .onConflictDoNothing({
            target: [deviceKeys.network, deviceKeys.appAttestKeyId],
          })
          .returning({ id: deviceKeys.id })

        if (inserted.length > 0) {
          res.status(201).json({ ok: true, expiresAt: unixSeconds(expiresAt) })
          return
        }

        // Conflict → another request won the race. Re-fetch and decide.
        const raced = await selectDeviceRow(db, network, appAttestKeyId)
        if (!raced) {
          // Extremely unlikely; implies the row existed for the conflict but
          // vanished before our re-read. Surface as 500 rather than silently
          // succeeding.
          res.status(500).json({ error: "register_race_inconsistent" })
          return
        }
        respondFromExistingRow(raced, attestationObject, res)
      } catch (err) {
        console.error("[POST /register] error:", err)
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
      }
    },
  )

  return router
}

// ── Helpers ─────────────────────────────────────────────────────────────────

async function selectDeviceRow(db: Database, network: string, appAttestKeyId: string) {
  const rows = await db
    .select()
    .from(deviceKeys)
    .where(
      and(eq(deviceKeys.network, network), eq(deviceKeys.appAttestKeyId, appAttestKeyId)),
    )
    .limit(1)
  return rows[0] ?? null
}

/**
 * Shared idempotent-response logic: given an existing device row + the
 * submitted attestation bytes, decide between 200 (byte-match → confirm) and
 * 409 (revoked / key reused with different attestation).
 */
function respondFromExistingRow(
  row: { revokedAt: Date | null; attestationObject: Buffer; expiresAt: Date },
  submittedAttestation: Buffer,
  res: Response,
): void {
  if (row.revokedAt !== null) {
    res.status(409).json({ error: "revoked" })
    return
  }
  if (row.attestationObject.equals(submittedAttestation)) {
    res.status(200).json({ ok: true, expiresAt: unixSeconds(row.expiresAt) })
    return
  }
  res.status(409).json({ error: "key_already_enrolled" })
}

function unixSeconds(d: Date): number {
  return Math.floor(d.getTime() / 1000)
}
