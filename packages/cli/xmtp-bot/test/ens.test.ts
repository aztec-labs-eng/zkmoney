import { afterEach, describe, expect, test, vi } from "vitest"

import { resolveTag } from "../src/ens.ts"

afterEach(() => {
  vi.restoreAllMocks()
})

describe("resolveTag", () => {
  test("returns null without fetching when no gateway URL is configured (registration retired)", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch")
    const result = await resolveTag({ tag: "alice", rollupId: "1", gatewayUrl: "" })
    expect(result).toBeNull()
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  test("returns null on 404 (unknown tag)", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("not found", { status: 404 }))
    const result = await resolveTag({
      tag: "ghost",
      rollupId: "1",
      gatewayUrl: "https://ens.example",
    })
    expect(result).toBeNull()
  })

  test("parses a successful resolution and defaults xmtpAddress to null", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({ l2Address: "0xabc", taggingPublicKey: "0xdef", rollupId: "1" }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    )
    const result = await resolveTag({
      tag: "alice",
      rollupId: "1",
      gatewayUrl: "https://ens.example/",
    })
    expect(result).toEqual({
      l2Address: "0xabc",
      taggingPublicKey: "0xdef",
      rollupId: "1",
      xmtpAddress: null,
    })
  })

  test("throws on other non-2xx responses", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("boom", { status: 500 }))
    await expect(
      resolveTag({ tag: "alice", rollupId: "1", gatewayUrl: "https://ens.example" }),
    ).rejects.toThrow(/resolve-l2 failed \(500\)/)
  })
})
