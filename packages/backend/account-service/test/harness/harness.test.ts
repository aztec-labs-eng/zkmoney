/** The harness helpers' own pins — properties every consuming suite silently relies on. */
import type { Server } from "node:http"
import { describe, expect, it } from "vitest"
import express from "express"

import { captureErrors } from "./captureErrors.js"
import { domainOnlyConfig, TEST_PEPPER } from "./config.js"
import { withServer } from "./withServer.js"

describe("withServer", () => {
  it("serves the app on the base URL it hands out", async () => {
    const app = express()
    app.get("/ping", (_req, res) => void res.json({ ok: true }))
    await withServer(app, async (base) => {
      const res = await fetch(`${base}/ping`)
      expect(res.status).toBe(200)
    })
  })

  it("resolves only after the server's close callback has fired", async () => {
    const app = express()
    let server: Server | undefined
    const listen = app.listen.bind(app)
    app.listen = ((...args: Parameters<Express.Application["listen"]>) => {
      server = listen(...(args as Parameters<typeof listen>))
      return server
    }) as typeof app.listen
    let closeFinished = false
    await withServer(app, async () => {
      const close = server!.close.bind(server!)
      server!.close = ((cb?: (err?: Error) => void) =>
        close((err) => {
          setTimeout(() => {
            closeFinished = true
            cb?.(err)
          }, 20)
        })) as typeof server.close
    })
    // An implementation that fires close() without awaiting its callback resolves too early.
    expect(closeFinished).toBe(true)
  })
})

describe("domainOnlyConfig", () => {
  it("pins the complete literal shape, so a drifted default cannot hide behind consuming suites", () => {
    expect(domainOnlyConfig()).toEqual({
      port: 0,
      enabledServices: ["domain"],
      IS_TEST_MODE: true,
      trustedProxyToken: "",
      freeze: false,
      entitlementsToken: "",
      chainId: 31337n,
      registry: `0x${"11".repeat(20)}`,
      domainOwnerPrivateKey: `0x${"77".repeat(32)}`,
      domainValidityWindowSeconds: 3600,
      reservationLeaseSeconds: 120,
      reservationHoldSeconds: 1_296_000,
      maxClaimAttempts: 5,
      registrationFee: 0n,
      registrationMin: 0n,
      registrationSweepFee: 0n,
      waivedFee: 0n,
      waivedMin: 0n,
      reducedTermsMax: 0,
      rateLimitPepper: TEST_PEPPER,
      acceptedCredentials: ["bootstrap-key"],
    })
  })

  it("spreads overrides on top", () => {
    expect(domainOnlyConfig({ freeze: true }).freeze).toBe(true)
  })
})

describe("captureErrors", () => {
  it("collects messages with the default formatter and restores the original sink", () => {
    const original = console.error
    const captured = captureErrors()
    console.error(new Error("boom"), "extra")
    captured.restore()
    expect(captured.lines).toEqual(["boom extra"])
    expect(console.error).toBe(original)
  })

  it("honours a custom formatter", () => {
    // The load harness needs the class name: DeadlineExceeded carries neither name nor message.
    const captured = captureErrors((a) =>
      a instanceof Error ? `${a.constructor.name}(${a.message})` : String(a),
    )
    console.error(new RangeError("boom"))
    captured.restore()
    expect(captured.lines).toEqual(["RangeError(boom)"])
  })
})
