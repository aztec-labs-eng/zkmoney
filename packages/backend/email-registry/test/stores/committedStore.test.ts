import { describe, it, expect, beforeEach } from "vitest"
import { mockClient } from "aws-sdk-client-mock"
import { DynamoDBDocumentClient, GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb"

// Env must be set before the store module's lazy table-name getters run.
process.env.JWK_COMMITTED_TABLE = "test-jwk-committed"
process.env.JWK_PROBE_STATE_TABLE = "test-jwk-probe-state"
process.env.AWS_REGION = "eu-west-2"

const { getCommitted, putCommitted } = await import("../../src/stores/committedStore.js")
const { getAbsence, bumpAbsence, resetAbsence, clearOnCommit } = await import(
  "../../src/stores/probeStateStore.js"
)

const ddbMock = mockClient(DynamoDBDocumentClient)

const NETWORK = "staging-testnet"
const GOOGLE = "https://accounts.google.com"

describe("committedStore", () => {
  beforeEach(() => {
    ddbMock.reset()
  })

  it("round-trips a committed set + fingerprint (put then get)", async () => {
    // putCommitted writes; capture the item the mock receives and replay it on get.
    let stored: Record<string, unknown> | undefined
    ddbMock.on(PutCommand).callsFake((input) => {
      stored = input.Item
      return {}
    })
    ddbMock.on(GetCommand).callsFake(() => ({ Item: stored }))

    const ids = ["0xaa", "0xbb"]
    const put = await putCommitted(NETWORK, GOOGLE, ids, "fp-123")
    expect(put.isOk()).toBe(true)

    const got = await getCommitted(NETWORK, GOOGLE)
    expect(got.isOk()).toBe(true)
    expect(got._unsafeUnwrap()).toEqual({ jwkIds: ids, fingerprint: "fp-123" })
  })

  it("keys by (networkKey, issuer) composite pk", async () => {
    const captured: unknown[] = []
    ddbMock.on(PutCommand).callsFake((input) => {
      captured.push(input.Key ?? (input.Item as { pk: string }).pk)
      return {}
    })
    await putCommitted(NETWORK, GOOGLE, ["0xaa"], "fp")
    expect(captured[0]).toBe(`${NETWORK}#${GOOGLE}`)
  })

  it("returns null on cold start (no committed item)", async () => {
    ddbMock.on(GetCommand).resolves({}) // no Item
    const got = await getCommitted(NETWORK, GOOGLE)
    expect(got.isOk()).toBe(true)
    expect(got._unsafeUnwrap()).toBeNull()
  })

  it("surfaces a STORE_ERROR (not null) when the store is unreachable", async () => {
    ddbMock.on(GetCommand).rejects(new Error("ECONNREFUSED"))
    const got = await getCommitted(NETWORK, GOOGLE)
    expect(got.isErr()).toBe(true)
    expect(got._unsafeUnwrapErr().code).toBe("STORE_ERROR")
  })
})

describe("probeStateStore — absence counters", () => {
  // In-memory item store so bump/reset/get share the same row across the
  // read-modify-write cycle the store performs internally.
  let item: Record<string, unknown> | undefined

  beforeEach(() => {
    ddbMock.reset()
    item = undefined
    ddbMock.on(GetCommand).callsFake(() => ({ Item: item }))
    ddbMock.on(PutCommand).callsFake((input) => {
      item = input.Item
      return {}
    })
  })

  it("bump increments count and preserves firstAbsentAt across bumps", async () => {
    const first = await bumpAbsence(NETWORK, GOOGLE, ["0xkey"], 1000)
    expect(first._unsafeUnwrap()["0xkey"]).toEqual({ count: 1, firstAbsentAt: 1000 })

    // Second bump at a later time: count climbs, firstAbsentAt stays at 1000.
    const second = await bumpAbsence(NETWORK, GOOGLE, ["0xkey"], 5000)
    expect(second._unsafeUnwrap()["0xkey"]).toEqual({ count: 2, firstAbsentAt: 1000 })

    const got = await getAbsence(NETWORK, GOOGLE)
    expect(got._unsafeUnwrap()["0xkey"]).toEqual({ count: 2, firstAbsentAt: 1000 })
  })

  it("reset removes a reappeared key (flap, not removal)", async () => {
    await bumpAbsence(NETWORK, GOOGLE, ["0xkey"], 1000)
    const reset = await resetAbsence(NETWORK, GOOGLE, ["0xkey"])
    expect(reset._unsafeUnwrap()["0xkey"]).toBeUndefined()

    const got = await getAbsence(NETWORK, GOOGLE)
    expect(got._unsafeUnwrap()).toEqual({})
  })

  it("clearOnCommit zeroes all absence records", async () => {
    await bumpAbsence(NETWORK, GOOGLE, ["0xa", "0xb"], 1000)
    await clearOnCommit(NETWORK, GOOGLE)
    const got = await getAbsence(NETWORK, GOOGLE)
    expect(got._unsafeUnwrap()).toEqual({})
  })

  it("getAbsence returns {} on cold start", async () => {
    const got = await getAbsence(NETWORK, GOOGLE)
    expect(got.isOk()).toBe(true)
    expect(got._unsafeUnwrap()).toEqual({})
  })
})
