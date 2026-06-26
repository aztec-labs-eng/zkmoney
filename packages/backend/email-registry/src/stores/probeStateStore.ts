import { GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb"
import { Result, ok, err } from "neverthrow"
import { logger } from "../utils/logger"
import { getDocClient, probeStateTableName, type StoreError } from "./client.js"

// Per-(network, issuer, jwk_id) consecutive-absence counter + first-absent
// timestamp. Drives remove-safe: a key is removed only after it has been
// absent for N consecutive observations AND a minimum elapsed time.
//
// Both the probe and the commit task read+write this map (only the committer holds the commit lock), so the whole per-issuer map is one item keyed by
// `${networkKey}#${issuer}`, so a read is a single GetItem.

export type AbsenceRecord = {
  count: number
  firstAbsentAt: number
}

export type AbsenceMap = Record<string, AbsenceRecord>

function absenceKey(networkKey: string, issuer: string): string {
  return `${networkKey}#${issuer}`
}

// {} = no absences yet, distinct from STORE_ERROR (see StoreError).
export async function getAbsence(
  networkKey: string,
  issuer: string,
): Promise<Result<AbsenceMap, StoreError>> {
  try {
    const res = await getDocClient().send(
      new GetCommand({
        TableName: probeStateTableName(),
        Key: { pk: absenceKey(networkKey, issuer) },
      }),
    )
    if (!res.Item) return ok({})
    return ok((res.Item.absences as AbsenceMap) ?? {})
  } catch (error) {
    logger.error("getAbsence failed:", error)
    return err({ code: "STORE_ERROR", message: "Failed to read probe-state store", cause: error })
  }
}

// Read-modify-write rather than a conditional UpdateItem: the per-issuer map is
// small (≤ MAX_KEYS_PER_ISSUER) and a single observer advances it per run, so
// the simpler form is correct here. Revisit if probe concurrency changes.
export async function bumpAbsence(
  networkKey: string,
  issuer: string,
  absentJwkIds: string[],
  now: number = Date.now(),
): Promise<Result<AbsenceMap, StoreError>> {
  const current = await getAbsence(networkKey, issuer)
  if (current.isErr()) return err(current.error)

  const next: AbsenceMap = { ...current.value }
  for (const id of absentJwkIds) {
    const prev = next[id]
    next[id] = prev
      ? { count: prev.count + 1, firstAbsentAt: prev.firstAbsentAt }
      : { count: 1, firstAbsentAt: now }
  }

  const written = await writeAbsenceMap(networkKey, issuer, next)
  if (written.isErr()) return err(written.error)
  return ok(next)
}

// Clear the absence record for jwk_ids that reappeared (a key seen again resets
// to zero — it was a flap, not a removal).
export async function resetAbsence(
  networkKey: string,
  issuer: string,
  reappearedJwkIds: string[],
): Promise<Result<AbsenceMap, StoreError>> {
  const current = await getAbsence(networkKey, issuer)
  if (current.isErr()) return err(current.error)

  const next: AbsenceMap = { ...current.value }
  for (const id of reappearedJwkIds) delete next[id]

  const written = await writeAbsenceMap(networkKey, issuer, next)
  if (written.isErr()) return err(written.error)
  return ok(next)
}

// Drop all absence records after a confirmed commit for this issuer — the
// committed set is now the new baseline, so stale counters must not survive.
export async function clearOnCommit(
  networkKey: string,
  issuer: string,
): Promise<Result<void, StoreError>> {
  const written = await writeAbsenceMap(networkKey, issuer, {})
  if (written.isErr()) return err(written.error)
  return ok(undefined)
}

async function writeAbsenceMap(
  networkKey: string,
  issuer: string,
  absences: AbsenceMap,
): Promise<Result<void, StoreError>> {
  try {
    await getDocClient().send(
      new PutCommand({
        TableName: probeStateTableName(),
        Item: { pk: absenceKey(networkKey, issuer), absences, updatedAt: Date.now() },
      }),
    )
    return ok(undefined)
  } catch (error) {
    logger.error("writeAbsenceMap failed:", error)
    return err({ code: "STORE_ERROR", message: "Failed to write probe-state store", cause: error })
  }
}
