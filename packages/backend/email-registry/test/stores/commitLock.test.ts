import { describe, it, expect, beforeEach } from "vitest"
import { mockClient } from "aws-sdk-client-mock"
import { DynamoDBDocumentClient, PutCommand, UpdateCommand, DeleteCommand } from "@aws-sdk/lib-dynamodb"
import { ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb"

process.env.JWK_COMMITTED_TABLE = "test-jwk-committed"
process.env.JWK_PROBE_STATE_TABLE = "test-jwk-probe-state"
process.env.AWS_REGION = "eu-west-2"

const { acquire, renew, release } = await import("../../src/stores/commitLock.js")

const ddbMock = mockClient(DynamoDBDocumentClient)

const NETWORK = "staging-testnet"

// A faithful-enough model of DynamoDB's atomic conditional write: one in-memory
// lock item, with the same OR-of-(absent | ttl-expired) acquire condition and
// owner-conditioned renew/release the store relies on. NOTE: a mock cannot prove
// DynamoDB actually serializes two concurrent PutItems — that atomicity is real
// only against the service. A staging smoke run is the true proof of
// mutual-exclusion; this asserts our condition expressions encode the intended
// semantics.
function installLockModel() {
  let lock: { pk: string; ownerId: string; ttl: number } | undefined

  const conditionFails = () =>
    new ConditionalCheckFailedException({ message: "conditional check failed", $metadata: {} })

  ddbMock.on(PutCommand).callsFake((input) => {
    const item = input.Item as { pk: string; ownerId: string; ttl: number }
    const now = input.ExpressionAttributeValues?.[":now"] as number
    // Acquire: allowed if no lock OR the held lock's ttl has expired.
    const free = !lock || lock.ttl < now
    if (!free) throw conditionFails()
    lock = { pk: item.pk, ownerId: item.ownerId, ttl: item.ttl }
    return {}
  })

  ddbMock.on(UpdateCommand).callsFake((input) => {
    const owner = input.ExpressionAttributeValues?.[":owner"] as string
    const newTtl = input.ExpressionAttributeValues?.[":newTtl"] as number
    if (!lock || lock.ownerId !== owner) throw conditionFails()
    lock = { ...lock, ttl: newTtl }
    return {}
  })

  ddbMock.on(DeleteCommand).callsFake((input) => {
    const owner = input.ExpressionAttributeValues?.[":owner"] as string
    if (!lock || lock.ownerId !== owner) throw conditionFails()
    lock = undefined
    return {}
  })
}

describe("commitLock — mutual exclusion", () => {
  beforeEach(() => {
    ddbMock.reset()
    installLockModel()
  })

  it("first acquire succeeds, a second concurrent acquire fails", async () => {
    const a = await acquire(NETWORK, "owner-a", 300)
    expect(a._unsafeUnwrap()).toBe(true)

    const b = await acquire(NETWORK, "owner-b", 300)
    expect(b._unsafeUnwrap()).toBe(false)
  })

  it("a TTL-expired lock is re-acquirable by another owner", async () => {
    // owner-a takes a lock that expires effectively immediately (ttl in the past
    // relative to the next acquire's `now`). The store uses real wall-clock
    // seconds, so use a negative ttl to land the expiry behind `now`.
    const a = await acquire(NETWORK, "owner-a", -10)
    expect(a._unsafeUnwrap()).toBe(true)

    const b = await acquire(NETWORK, "owner-b", 300)
    expect(b._unsafeUnwrap()).toBe(true)
  })

  it("release frees the lock for the next acquirer", async () => {
    expect((await acquire(NETWORK, "owner-a", 300))._unsafeUnwrap()).toBe(true)
    expect((await release(NETWORK, "owner-a"))._unsafeUnwrap()).toBe(true)
    expect((await acquire(NETWORK, "owner-b", 300))._unsafeUnwrap()).toBe(true)
  })

  it("renew succeeds for the holder, fails for a non-holder", async () => {
    await acquire(NETWORK, "owner-a", 300)
    expect((await renew(NETWORK, "owner-a", 300))._unsafeUnwrap()).toBe(true)
    expect((await renew(NETWORK, "owner-b", 300))._unsafeUnwrap()).toBe(false)
  })

  it("release by a non-holder is a no-op (returns false), not an error", async () => {
    await acquire(NETWORK, "owner-a", 300)
    const r = await release(NETWORK, "owner-b")
    expect(r.isOk()).toBe(true)
    expect(r._unsafeUnwrap()).toBe(false)
  })

  it("surfaces a STORE_ERROR on a non-conditional failure", async () => {
    ddbMock.reset()
    ddbMock.on(PutCommand).rejects(new Error("ProvisionedThroughputExceeded"))
    const a = await acquire(NETWORK, "owner-a", 300)
    expect(a.isErr()).toBe(true)
    expect(a._unsafeUnwrapErr().code).toBe("STORE_ERROR")
  })
})
