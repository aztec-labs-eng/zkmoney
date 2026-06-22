import { GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb"
import { Result, ok, err } from "neverthrow"
import { logger } from "../utils/logger"
import { committedTableName, getDocClient, type StoreError } from "./client.js"

// The committed store mirrors on-chain after each confirmed commit. It is the
// single baseline for both the probe trigger and the committer's
// change-detection (DESIGN B4). On-chain is ground truth; this is its post-confirm
// mirror, written only by the committer.

export type CommittedEntry = {
  jwkIds: string[]
  fingerprint: string
}

// pk = `${networkKey}#${issuer}`. The lock item (commitLock.ts) lives in the
// same table under a distinct pk shape, so committed-set reads never collide
// with the lock.
function committedKey(networkKey: string, issuer: string): string {
  return `${networkKey}#${issuer}`
}

// Returns null when no committed item exists (cold start) — distinct from a
// STORE_ERROR (store unreachable), which callers must treat as "unknown", not
// "empty".
export async function getCommitted(
  networkKey: string,
  issuer: string,
): Promise<Result<CommittedEntry | null, StoreError>> {
  try {
    const res = await getDocClient().send(
      new GetCommand({
        TableName: committedTableName(),
        Key: { pk: committedKey(networkKey, issuer) },
      }),
    )

    if (!res.Item) return ok(null)

    return ok({
      jwkIds: (res.Item.jwkIds as string[]) ?? [],
      fingerprint: (res.Item.fingerprint as string) ?? "",
    })
  } catch (error) {
    logger.error("getCommitted failed:", error)
    return err({ code: "STORE_ERROR", message: "Failed to read committed store", cause: error })
  }
}

// Committer-only. Written immediately after each issuer's own on-chain confirm
// (never batched — R5), so a crash between confirm and put self-heals on the
// next run.
export async function putCommitted(
  networkKey: string,
  issuer: string,
  jwkIds: string[],
  fingerprint: string,
): Promise<Result<void, StoreError>> {
  try {
    await getDocClient().send(
      new PutCommand({
        TableName: committedTableName(),
        Item: {
          pk: committedKey(networkKey, issuer),
          jwkIds,
          fingerprint,
          updatedAt: Date.now(),
        },
      }),
    )
    return ok(undefined)
  } catch (error) {
    logger.error("putCommitted failed:", error)
    return err({ code: "STORE_ERROR", message: "Failed to write committed store", cause: error })
  }
}
