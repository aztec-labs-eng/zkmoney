import { afterEach, describe, expect, it, vi } from "vitest"
import { ping } from "../src/lib/metrics"
import {
  NETWORK_GUARD,
  assertNoViolations,
  createNetworkGuard,
  type NetworkGuard,
} from "./setup/networkGuard"

const installed = () => (globalThis as Record<symbol, unknown>)[NETWORK_GUARD] as NetworkGuard

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("the test network guard", () => {
  it("refuses the metrics ping before its transport, and the swallowed refusal still fails", async () => {
    const transport = vi.fn(async () => new Response(null, { status: 204 }))
    const guard = createNetworkGuard(transport)
    vi.stubGlobal("fetch", guard.fetch)

    // The real fire-and-forget door: it catches the rejection, so nothing throws here.
    expect(() => ping("campaign_queue_viewed")).not.toThrow()
    await Promise.resolve()

    expect(transport).not.toHaveBeenCalled()
    expect(() => assertNoViolations(guard)).toThrow(
      "https://wallet.staging.zk.money/svc/usage/events",
    )
    // The check consumes what it reported.
    expect(() => assertNoViolations(guard)).not.toThrow()
  })

  it("passes loopback and relative URLs to the transport", async () => {
    const transport = vi.fn(async () => new Response(null, { status: 204 }))
    const guard = createNetworkGuard(transport)
    await guard.fetch("http://127.0.0.1:4000/api")
    await guard.fetch(new Request("http://localhost:3000/x"))
    await guard.fetch("http://[::1]:5000/")
    await guard.fetch("/api/registration/available")
    expect(transport).toHaveBeenCalledTimes(4)
    expect(() => assertNoViolations(guard)).not.toThrow()
  })

  it("refuses every other host, Request objects included", async () => {
    const transport = vi.fn(async () => new Response(null, { status: 204 }))
    const guard = createNetworkGuard(transport)
    await expect(guard.fetch(new Request("https://us.i.posthog.com/batch/"))).rejects.toThrow()
    await expect(guard.fetch("http://localhost.example.com/")).rejects.toThrow()
    expect(transport).not.toHaveBeenCalled()
    expect(guard.takeViolations()).toEqual([
      "https://us.i.posthog.com/batch/",
      "http://localhost.example.com/",
    ])
  })

  it("is installed for this file and survives the suite's stub and restore calls", () => {
    const guard = installed()
    expect(globalThis.fetch).toBe(guard.fetch)
    vi.stubGlobal("fetch", vi.fn())
    expect(globalThis.fetch).not.toBe(guard.fetch)
    vi.unstubAllGlobals()
    expect(globalThis.fetch).toBe(guard.fetch)
    vi.spyOn(globalThis, "fetch")
    vi.restoreAllMocks()
    expect(globalThis.fetch).toBe(guard.fetch)
  })
})
