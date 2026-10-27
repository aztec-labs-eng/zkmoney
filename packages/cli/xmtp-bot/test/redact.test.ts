import { describe, expect, test } from "vitest"
import { redactUrl, scrubUrls, stringifyScrubbed } from "../src/redact.ts"

const SECRET = "ROUND7SECRET"

describe("scrubUrls", () => {
  test.each([
    ["an IPv6 host", `https://[2001:db8::1]/rpc?key=${SECRET}`],
    ["a paren in the path", `https://rpc.example/a)b?key=${SECRET}`],
    ["an apostrophe sub-delimiter", `https://rpc.example/a'b?key=${SECRET}`],
    ["a websocket endpoint", `wss://rpc.example/v2/${SECRET}`],
    ["a trailing comma", `tried https://rpc.example/v2/${SECRET}, then gave up`],
    ["userinfo", `https://user:${SECRET}@rpc.example/path`],
  ])("scrubs %s", (_label, text) => {
    expect(scrubUrls(text)).not.toContain(SECRET)
  })

  test("keeps the host, which is the diagnostic value", () => {
    expect(scrubUrls(`https://rpc.example/v2/${SECRET}`)).toContain("rpc.example")
  })
})

describe("stringifyScrubbed", () => {
  test("emits parseable JSON when a scrubbed string abuts an escaped quote", () => {
    // Scrubbing the SERIALIZED form ate the backslash of \" and left an unescaped quote here.
    const payload = { kind: "text", body: `see https://rpc.example/path?key=${SECRET}" then continue` }

    const line = stringifyScrubbed(payload)

    expect(() => JSON.parse(line)).not.toThrow()
    expect(line).not.toContain(SECRET)
    expect(JSON.parse(line).body).toContain("rpc.example")
  })

  test("writes a bigint as its decimal string", () => {
    expect(JSON.parse(stringifyScrubbed({ amountAtomic: 1_500_000n }))).toEqual({
      amountAtomic: "1500000",
    })
  })

  test("leaves non-string leaves alone", () => {
    expect(JSON.parse(stringifyScrubbed({ n: 1, b: true, nil: null }))).toEqual({
      n: 1,
      b: true,
      nil: null,
    })
  })
})

describe("redactUrl", () => {
  test("is stable for the same URL and differs for another key on the same host", () => {
    const a = redactUrl(`https://rpc.example/v2/${SECRET}`)
    expect(a).toBe(redactUrl(`https://rpc.example/v2/${SECRET}`))
    expect(a).not.toBe(redactUrl("https://rpc.example/v2/OTHERKEY"))
  })

  test("handles unset and unparseable without echoing input", () => {
    expect(redactUrl(undefined)).toBe("(unset)")
    expect(redactUrl(`not-a-url-${SECRET}`)).not.toContain(SECRET)
  })
})

describe("installOutputScrubber", () => {
  test("scrubs string and Buffer writes on the main thread", async () => {
    const { installOutputScrubber } = await import("../src/redact.ts")
    const original = process.stdout.write
    const captured: string[] = []
    process.stdout.write = ((c: unknown) => {
      captured.push(typeof c === "string" ? c : Buffer.from(c as Uint8Array).toString())
      return true
    }) as typeof process.stdout.write

    try {
      installOutputScrubber()
      process.stdout.write(`plain https://rpc.example/v2/${SECRET}\n`)
      // A Buffer write bypasses a string-only guard entirely.
      process.stdout.write(Buffer.from(`buffered https://rpc.example/v2/${SECRET}\n`))
    } finally {
      process.stdout.write = original
    }

    expect(captured).toHaveLength(2)
    for (const line of captured) {
      expect(line).not.toContain(SECRET)
      expect(line).toContain("rpc.example")
    }
  })
})
