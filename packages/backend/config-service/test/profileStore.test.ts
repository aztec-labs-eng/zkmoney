import { describe, expect, it } from "vitest"
import { ConcurrentProfileWrite, ProfileStore, profileKey } from "../src/profileStore.ts"
import { parseConfigProfile } from "../src/schema.ts"
import { stagingDoc } from "./helpers.ts"

interface Call {
  name: string
  input: Record<string, any>
}

function stubStore(options: { body?: string; etag?: string; getError?: unknown; putError?: unknown } = {}) {
  const calls: Call[] = []
  const send = async (command: any) => {
    const name = command.constructor.name
    calls.push({ name, input: command.input })
    if (name === "GetObjectCommand") {
      if (options.getError) throw options.getError
      return { Body: { transformToString: async () => options.body ?? "" }, ETag: options.etag }
    }
    if (name === "PutObjectCommand" && options.putError) throw options.putError
    return {}
  }
  return { calls, s3: { send } as any, cloudfront: { send } as any }
}

const notFound = Object.assign(new Error("NoSuchKey"), { name: "NoSuchKey" })
const preconditionFailed = Object.assign(new Error("At least one of the pre-conditions failed"), {
  $metadata: { httpStatusCode: 412 },
})

describe("ProfileStore.read", () => {
  it("returns the published document with its etag", async () => {
    const stub = stubStore({ body: JSON.stringify(stagingDoc()), etag: '"abc123"' })
    const store = new ProfileStore("bucket", stub)
    const stored = await store.read("staging")

    expect(stored.profile.profileId).toBe("staging")
    expect(stored.etag).toBe('"abc123"')
    expect(stub.calls[0].input.Key).toBe(profileKey("staging"))
  })

  it("falls back to the checked-in seed when nothing is published yet", async () => {
    const store = new ProfileStore("bucket", stubStore({ getError: notFound }))
    const stored = await store.read("staging")

    expect(stored.profile.profileId).toBe("staging")
    // No etag means the write creates the object rather than replacing it.
    expect(stored.etag).toBeUndefined()
  })

  it("fails loudly on an unreadable document rather than seeding over it", async () => {
    const store = new ProfileStore("bucket", stubStore({ getError: new Error("AccessDenied") }))
    await expect(store.read("staging")).rejects.toThrow(/AccessDenied/)
  })
})

describe("ProfileStore.write", () => {
  it("makes a replacement conditional on the etag it read", async () => {
    const stub = stubStore()
    const store = new ProfileStore("bucket", stub)
    await store.write(parseConfigProfile(stagingDoc()), '"abc123"')

    const put = stub.calls.find((call) => call.name === "PutObjectCommand")!
    expect(put.input.IfMatch).toBe('"abc123"')
    expect(put.input.IfNoneMatch).toBeUndefined()
    expect(put.input.ContentType).toBe("application/json")
  })

  it("makes a first publication conditional on the object not existing", async () => {
    const stub = stubStore()
    await new ProfileStore("bucket", stub).write(parseConfigProfile(stagingDoc()))

    const put = stub.calls.find((call) => call.name === "PutObjectCommand")!
    expect(put.input.IfNoneMatch).toBe("*")
    expect(put.input.IfMatch).toBeUndefined()
  })

  it("reports a lost race instead of overwriting the winner", async () => {
    const store = new ProfileStore("bucket", stubStore({ putError: preconditionFailed }))
    await expect(store.write(parseConfigProfile(stagingDoc()), '"stale"')).rejects.toBeInstanceOf(
      ConcurrentProfileWrite,
    )
  })

  it("invalidates the profile path, so what is written is what is served", async () => {
    const stub = stubStore()
    const store = new ProfileStore("bucket", stub, "D123")
    await store.write(parseConfigProfile(stagingDoc()), '"abc123"')

    const invalidation = stub.calls.find((call) => call.name === "CreateInvalidationCommand")!
    expect(invalidation.input.DistributionId).toBe("D123")
    expect(invalidation.input.InvalidationBatch.Paths.Items).toEqual(["/profiles/staging.json"])
  })

  it("refuses to publish a document that would not validate", async () => {
    const broken = { ...parseConfigProfile(stagingDoc()), canonical: "nope" } as any
    await expect(new ProfileStore("bucket", stubStore()).write(broken, '"abc"')).rejects.toThrow(/canonical/)
  })
})
