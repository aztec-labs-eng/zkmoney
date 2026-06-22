import { PutCommand, UpdateCommand, DeleteCommand } from "@aws-sdk/lib-dynamodb"
import { ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb"
import { Result, ok, err } from "neverthrow"
import { logger } from "../utils/logger"
import { committedTableName, getDocClient, type StoreError } from "./client.js"

// Per-network commit lock (R9): the conditional-write primitive that guarantees
// at most one commit task per network at a time. The lock item lives in the
// committed table under a distinct pk (`lock#<networkKey>`), so it never
// collides with a committed-set row.
//
// TTL contract: `ttlSeconds` MUST exceed Fargate boot + PXE init + a full
// commit, otherwise a healthy slow run can be reclaimed mid-flight. The holder
// must renew() periodically so a long run isn't reclaimed; release() frees it on
// clean exit. `ttl` is epoch-seconds and matches the committed table's TTL
// attribute, so a crashed holder's item is also garbage-collected by DynamoDB.

function lockKey(networkKey: string): string {
  return `lock#${networkKey}`
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000)
}

// Acquire the lock. Succeeds (returns true) only if no lock item exists OR the
// existing item's ttl is already in the past (a crashed/expired holder). A live
// lock held by someone else returns false.
//
// The condition is checked atomically by DynamoDB on the single PutItem; a
// loser sees ConditionalCheckFailedException and gets `false`. Any other error
// surfaces as a STORE_ERROR so the caller doesn't mistake a store outage for a
// held lock.
export async function acquire(
  networkKey: string,
  ownerId: string,
  ttlSeconds: number,
): Promise<Result<boolean, StoreError>> {
  const now = nowSeconds()
  try {
    await getDocClient().send(
      new PutCommand({
        TableName: committedTableName(),
        Item: { pk: lockKey(networkKey), ownerId, ttl: now + ttlSeconds, acquiredAt: now },
        // Free if absent, or if the current holder's ttl has already expired.
        ConditionExpression: "attribute_not_exists(pk) OR #ttl < :now",
        ExpressionAttributeNames: { "#ttl": "ttl" },
        ExpressionAttributeValues: { ":now": now },
      }),
    )
    return ok(true)
  } catch (error) {
    if (error instanceof ConditionalCheckFailedException) return ok(false)
    logger.error("acquire lock failed:", error)
    return err({ code: "STORE_ERROR", message: "Failed to acquire commit lock", cause: error })
  }
}

// Extend the lock's ttl, conditioned on this owner still holding it. Returns
// false if the lock was lost (different owner / reclaimed) so a long run can
// abort rather than write against a lock it no longer holds.
export async function renew(
  networkKey: string,
  ownerId: string,
  ttlSeconds: number,
): Promise<Result<boolean, StoreError>> {
  const now = nowSeconds()
  try {
    await getDocClient().send(
      new UpdateCommand({
        TableName: committedTableName(),
        Key: { pk: lockKey(networkKey) },
        UpdateExpression: "SET #ttl = :newTtl",
        ConditionExpression: "attribute_exists(pk) AND ownerId = :owner",
        ExpressionAttributeNames: { "#ttl": "ttl" },
        ExpressionAttributeValues: { ":newTtl": now + ttlSeconds, ":owner": ownerId },
      }),
    )
    return ok(true)
  } catch (error) {
    if (error instanceof ConditionalCheckFailedException) return ok(false)
    logger.error("renew lock failed:", error)
    return err({ code: "STORE_ERROR", message: "Failed to renew commit lock", cause: error })
  }
}

// Release the lock, conditioned on ownership so a stale process can't delete a
// lock another holder has since acquired. A no-longer-held lock returns false
// (not an error) — the work is done either way.
export async function release(
  networkKey: string,
  ownerId: string,
): Promise<Result<boolean, StoreError>> {
  try {
    await getDocClient().send(
      new DeleteCommand({
        TableName: committedTableName(),
        Key: { pk: lockKey(networkKey) },
        ConditionExpression: "attribute_exists(pk) AND ownerId = :owner",
        ExpressionAttributeValues: { ":owner": ownerId },
      }),
    )
    return ok(true)
  } catch (error) {
    if (error instanceof ConditionalCheckFailedException) return ok(false)
    logger.error("release lock failed:", error)
    return err({ code: "STORE_ERROR", message: "Failed to release commit lock", cause: error })
  }
}
