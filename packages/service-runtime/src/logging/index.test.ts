import { describe, expect, it } from "vitest"

import {
  fingerprintUrl,
  safeErrorDetail,
  scrubSensitiveText,
  scrubUrls,
  structuredLogRecord,
} from "./index.js"

describe("logging confidentiality", () => {
  it("keeps only a URL host and stable digest", () => {
    const value = fingerprintUrl("https://user:password@rpc.example/v2/secret?key=also-secret")
    expect(value).toMatch(/^rpc\.example \([0-9a-f]{8}\)$/)
    expect(value).not.toContain("password")
    expect(value).not.toContain("secret")
  })

  it.each([
    ["a keyed path", "https://rpc.example/v2/SECRET"],
    ["a websocket endpoint", "wss://rpc.example/socket?key=SECRET"],
    ["userinfo", "https://user:SECRET@rpc.example/path"],
    ["an IPv6 host", "https://[2001:db8::1]/path?key=SECRET"],
    // The run stops only at whitespace, a double quote or a backtick. Ending it on punctuation is
    // what would leave `b?key=SECRET` behind for a URL containing a paren or sitting in brackets.
    ["a paren in the path", "https://rpc.example/a)b?key=SECRET"],
    ["an apostrophe sub-delimiter", "https://rpc.example/a'b?key=SECRET"],
  ])("scrubs %s", (_label, url) => {
    expect(scrubUrls(`request failed at ${url}, retrying`)).not.toContain("SECRET")
  })

  it("scrubs every occurrence in viem-shaped multi-line error text", () => {
    const scrubbed = scrubUrls(
      "HTTP request failed.\nURL: https://eth-sepolia.g.alchemy.com/v2/SECRET\n" +
        "Details: fetch failed\n    at request (https://eth-sepolia.g.alchemy.com/v2/SECRET)",
    )
    expect(scrubbed).not.toContain("SECRET")
    expect(scrubbed).toContain("eth-sepolia.g.alchemy.com")
  })

  it("keeps the punctuation that follows a scrubbed URL", () => {
    expect(scrubUrls("tried https://rpc.example/v2/SECRET, then gave up")).toMatch(
      /^tried rpc\.example \([0-9a-f]{8}\), then gave up$/,
    )
  })

  it("bounds arbitrary error details after URL scrubbing", () => {
    const detail = safeErrorDetail(
      new Error(`failed https://rpc.example/SECRET ${"x".repeat(50)}`),
      32,
    )
    expect(detail).toHaveLength(32)
    expect(detail).not.toContain("SECRET")
  })

  it("removes wallet identifiers, emails, and bearer credentials", () => {
    const detail = scrubSensitiveText(
      "wallet 0x1234567890123456789012345678901234567890 for person@example.com used Bearer abc123",
    )
    expect(detail).not.toContain("0x1234")
    expect(detail).not.toContain("person@example.com")
    expect(detail).not.toContain("abc123")
  })

  it.each([
    [
      "its path",
      "https://rpc.example/v2/k3y",
      "<pre>Cannot POST /v2/k3y</pre>",
      "<pre>Cannot POST [credential]</pre>",
    ],
    [
      "its JSON-escaped path",
      "https://rpc.example/v2/k3y",
      '{"path":"\\/v2\\/k3y"}',
      '{"path":"[credential]"}',
    ],
    [
      "its query",
      "https://rpc.example/?apikey=k3y",
      "rejected ?apikey=k3y",
      "rejected [credential]",
    ],
    [
      "a long key on its own",
      "https://rpc.example/v2/aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY",
      "unknown API key aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY",
      "unknown API key [credential]",
    ],
  ])(
    "redacts %s when a request error's body echoes it without the scheme",
    (_l, url, body, safe) => {
      const error = new Error(`HTTP request failed.\nURL: ${url}\nDetails: ${body}`, {
        cause: Object.assign(new Error("HTTP request failed."), { url }),
      })
      // The URL line keeps the digest of the whole URL, as the boot log prints it.
      expect(safeErrorDetail(error)).toBe(
        `HTTP request failed.\nURL: ${fingerprintUrl(url)}\nDetails: ${safe}`,
      )
    },
  )

  it("keeps what it found when reading an error's cause throws", () => {
    const url = "https://rpc.example/v2/k3y"
    const request = Object.assign(new Error("HTTP request failed."), { url })
    Object.defineProperty(request, "cause", {
      get() {
        throw new Error("revoked")
      },
    })
    expect(safeErrorDetail(new Error("POST /v2/k3y failed", { cause: request }))).toBe(
      "POST [credential] failed",
    )
  })

  it("removes a bare hex secret echoed by a parse error", () => {
    const secret = "9f3c1d7a2b8e4f6015c93a7d2e8b4f61a0d5c8e37b92f4a61d8c05e7b3a9f42c"
    const detail = safeErrorDetail(new Error(`Tried to create a Fr from an invalid string: ${secret}`))
    expect(detail).toBe("Tried to create a Fr from an invalid string: [identifier]")
  })
})

describe("structuredLogRecord", () => {
  it("produces a stable primitive-only envelope", () => {
    expect(
      structuredLogRecord(
        {
          level: "error",
          service: "account-service",
          environment: "staging",
          event: "http.request.completed",
          request_id: "request-id",
          status: 500,
          omitted: undefined,
        },
        () => new Date("2026-09-12T09:00:00.000Z"),
      ),
    ).toEqual({
      timestamp: "2026-09-12T09:00:00.000Z",
      level: "error",
      service: "account-service",
      environment: "staging",
      event: "http.request.completed",
      request_id: "request-id",
      status: 500,
    })
  })
})
