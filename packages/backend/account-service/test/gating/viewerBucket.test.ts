import { describe, expect, it } from "vitest"

import { viewerBucket } from "../../src/gating/rateLimiting.js"

describe("viewerBucket", () => {
  it("gives every address in one IPv6 /64 the same bucket", () => {
    const bucket = viewerBucket("2001:db8:1:2::1")
    expect(viewerBucket("2001:0db8:0001:0002:ffff:ffff:ffff:ffff")).toBe(bucket)
    expect(viewerBucket("2001:db8:1:3::1")).not.toBe(bucket)
  })

  it("buckets an IPv4-mapped address with its IPv4 address", () => {
    expect(viewerBucket("::ffff:192.0.2.7")).toBe(viewerBucket("192.0.2.7"))
    expect(viewerBucket("192.0.2.8")).not.toBe(viewerBucket("192.0.2.7"))
  })

  it("keeps a value that is not an address", () => {
    expect(viewerBucket("unknown")).toBe("unknown")
  })
})
