// @vitest-environment node
import { describe, expect, it } from "vitest"
import { rewriteSandboxResolverUrl } from "../src/features/requests/sandboxCcip"

describe("rewriteSandboxResolverUrl", () => {
  it("routes the local resolver through Vite's same-origin proxy", () => {
    expect(
      rewriteSandboxResolverUrl(
        "http://localhost:5070/{sender}/{data}.json",
        "http://localhost:5173",
      ),
    ).toBe("http://localhost:5173/svc/resolver/{sender}/{data}.json")
  })

  it("also rewrites the loopback IP but leaves remote gateways untouched", () => {
    expect(
      rewriteSandboxResolverUrl(
        "http://127.0.0.1:5070/{sender}/{data}.json",
        "http://localhost:4173",
      ),
    ).toBe("http://localhost:4173/svc/resolver/{sender}/{data}.json")
    expect(
      rewriteSandboxResolverUrl(
        "https://resolver.example/{sender}/{data}.json",
        "http://localhost:5173",
      ),
    ).toBe("https://resolver.example/{sender}/{data}.json")
  })
})
