import type { Request } from "express"
import { describe, expect, it } from "vitest"

import { PROXY_TOKEN_HEADER, VIEWER_IP_HEADER, viewerKey } from "../src/gating/rateLimiting.js"

const TOKEN = "proxy-token"

function request(ip: string | undefined, headers: Record<string, string> = {}): Request {
  return { ip, header: (name: string) => headers[name.toLowerCase()] } as unknown as Request
}

describe("viewerKey", () => {
  const key = viewerKey(TOKEN)

  it("keys every socket address in one IPv6 /64 the same", () => {
    expect(key(request("2806:269:3486:2cb::1"))).toBe("2806:269:3486:2cb::/64")
    expect(key(request("2806:269:3486:2cb:55:f9d4:15d4:4167"))).toBe("2806:269:3486:2cb::/64")
  })

  it("keys a named viewer by its /64 when the token is presented", () => {
    const named = request("10.0.0.1", {
      [PROXY_TOKEN_HEADER]: TOKEN,
      [VIEWER_IP_HEADER]: "2806:269:3486:2cb:b479:57a1:bc71:e14f",
    })
    expect(key(named)).toBe("2806:269:3486:2cb::/64")
  })

  it("keys an IPv4-mapped socket address as its IPv4", () => {
    expect(key(request("::ffff:203.0.113.7"))).toBe("203.0.113.7")
  })

  it("falls back to a shared key with no address", () => {
    expect(key(request(undefined))).toBe("unknown")
  })
})
