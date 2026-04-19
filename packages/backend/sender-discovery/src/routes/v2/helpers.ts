/**
 * Shared helpers for /v2/* route handlers.
 *
 * The version-floor check is deliberately NOT implemented as pre-route
 * middleware, because per §4.5 it must run AFTER signature verification (so
 * that a tampered header returns 401 bad_signature and a legit old client
 * returns 426 upgrade_required). Each route calls `parseAndFloorCheck` at
 * the right point in its flow.
 */

import type { Request, Response } from "express"
import { appVersionSchema } from "../../validation/schemasV2.js"
import { isBelowFloor, parseVersion, type ParsedVersion } from "../../appAttest/versionCheck.js"

/**
 * Parse the X-App-Version header. Returns a ParsedVersion on success; sends a
 * `400 version_header_missing` response and returns `null` on failure.
 */
export function parseVersionHeader(req: Request, res: Response): ParsedVersion | null {
  const raw = req.header("x-app-version")
  if (!raw) {
    res.status(400).json({ error: "version_header_missing" })
    return null
  }
  const parsed = appVersionSchema.safeParse(raw)
  if (!parsed.success) {
    res.status(400).json({ error: "version_header_missing" })
    return null
  }
  const v = parseVersion(parsed.data)
  if (!v) {
    res.status(400).json({ error: "version_header_missing" })
    return null
  }
  return v
}

/**
 * If the given version is below the floor, send `426 upgrade_required` and
 * return `true` (i.e. caller should abort). Otherwise return `false`.
 *
 * Must only be called after the assertion / attestation has verified, so the
 * version is authenticated (§4.5 check order).
 */
export function enforceVersionFloor(
  candidate: ParsedVersion,
  floor: ParsedVersion,
  res: Response,
): boolean {
  if (isBelowFloor(candidate, floor)) {
    res.status(426).json({
      error: "upgrade_required",
      minVersion: floor.raw,
      currentVersion: candidate.raw,
    })
    return true
  }
  return false
}
