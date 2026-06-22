import { GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb"
import { Result, ok, err } from "neverthrow"
import { logger } from "../utils/logger"
import { getDocClient, probeStateTableName, type StoreError } from "./client.js"

// Per-(network, issuer, jwk_id) consecutive-absence counter + first-absent
// timestamp. Drives remove-safe (R15): a key is removed only after it has been
// absent for N consecutive observations AND a minimum elapsed time.
//
// In Phase 1 the commit task is the sole observer/writer; in Phase 2 the probe
// writes it and the committer reads it (R14 probe-only-writes is a Phase-2
// invariant). The whole per-issuer absence map lives in one item keyed by
// `${networkKey}#${issuer}` so a read is a single GetItem.

export type AbsenceRecord = {
  count: number
  firstAbsentAt: number
}

export type AbsenceMap = Record<string, AbsenceRecord>

function absenceKey(networkKey: string, issuer: string): string {
  return `${networkKey}#${issuer}`
}

// Returns {} when no item exists. STORE_ERROR is reserved for an unreachable
// store, which callers must NOT confuse with "no absences observed yet".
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

// Increment the consecutive-absence counter for each jwk_id, preserving
// firstAbsentAt across bumps (it is set on the first absence and never
// rewritten while the key stays absent). A jwk_id absent this run but missing
// from the current map starts at count 1, firstAbsentAt = now.
//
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
