import { describe, expect, it } from "vitest"
import { buildQuery, CursorCodec, timestamp } from "../src/sources/query.js"

const codec = new CursorCodec(Buffer.alloc(32, 1))
const now = "2026-09-11T12:00:00.123456Z"
const build = (
  query: Parameters<typeof buildQuery>[0],
  environment = "staging",
  source = "error-reports",
) => buildQuery(query, now, environment, source, codec)

describe("bounded queries", () => {
  it("preserves microseconds and parameterizes literal search", () => {
    expect(timestamp(now)).toBe(now)
    const q = build({ search: "猫%_\\'", appVersion: "a".repeat(40), context: "送信" })
    expect(q.values).toContain("%猫\\%\\_\\\\'%")
    expect(q.values).toContain("送信")
    expect(q.where).not.toContain("猫")
    expect(q.limit).toBe(50)
  })
  it.each([
    { limit: 101 },
    { limit: 0 },
    { search: "ab" },
    { reportId: "9223372036854775808" },
    { from: "2026-01-01T00:00:00Z" },
    { from: "2026-02-30T00:00:00Z" },
    { from: "0000-01-01T00:00:00Z", to: "0000-01-02T00:00:00Z" },
    { asOf: "2026-09-11T12:00:00.123457Z" },
    { platform: ["web"] },
    { sort: "title" },
    { search: "abc\u0000" },
    { context: "send\u0000" },
    { platform: "\u0000" },
    { appVersion: "1\u00002" },
    { reportId: "1\u0000" },
  ])("rejects invalid inputs %j", (input) => {
    expect(() => build(input as never)).toThrow("invalid_query")
  })
  it("binds signed cursors to environment, source, filters and cutoff", () => {
    const q = build({ search: "abc" })
    const cursor = codec.encode({
      version: 1,
      environment: "staging",
      source: "error-reports",
      hash: q.hash,
      asOf: now,
      time: now,
      id: "9007199254740993",
    })
    expect(build({ search: "abc", cursor }).cursor?.id).toBe("9007199254740993")
    expect(() => build({ search: "abc", cursor }, "production")).toThrow("invalid_cursor")
    expect(() => build({ search: "abc", cursor }, "staging", "fake")).toThrow("invalid_cursor")
    expect(() => build({ search: "def", cursor })).toThrow("invalid_cursor")
    expect(() => build({ search: "abc", cursor, asOf: "2026-09-10T00:00:00Z" })).toThrow(
      "invalid_cursor",
    )
    expect(() => build({ cursor: cursor + "x" })).toThrow("invalid_cursor")
    expect(() => build({ cursor: "x".repeat(3000) })).toThrow("invalid_cursor")
  })
})
