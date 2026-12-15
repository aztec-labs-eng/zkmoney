import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import type { AddressInfo } from "node:net"
import type { Server } from "node:http"
import express from "express"

import {
  createMinimumVersionRouter,
  resolveMinimumVersions,
} from "../../src/routes/minimumVersion.js"

afterEach(() => {
  vi.restoreAllMocks()
})

describe("minimum versions from the environment", () => {
  it("reads each platform's minimum, with or without a build number", () => {
    expect(
      resolveMinimumVersions({
        APP_MINIMUM_VERSION_IOS: "0.0.1+202612031200",
        APP_MINIMUM_VERSION_ANDROID: "1.2.0",
      }),
    ).toEqual({ ios: "0.0.1+202612031200", android: "1.2.0" })
  })

  it("serves no minimum for an unset or empty key", () => {
    expect(resolveMinimumVersions({})).toEqual({ ios: null, android: null })
    expect(resolveMinimumVersions({ APP_MINIMUM_VERSION_IOS: "  " })).toEqual({
      ios: null,
      android: null,
    })
  })

  it("trims what an operator pasted around the value", () => {
    expect(resolveMinimumVersions({ APP_MINIMUM_VERSION_ANDROID: " 0.0.1+29409840\n" })).toEqual({
      ios: null,
      android: "0.0.1+29409840",
    })
  })

  it("serves no minimum, and warns, for a value the app could not compare", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    for (const value of [
      "v0.0.1",
      "0.0",
      "0.0.1+",
      "0.0.1+abc",
      "1.4.0-rc.2",
      "202612031200",
      "dev",
      "0123456789abcdef0123456789abcdef01234567",
      `0.0.1+${"9".repeat(17)}`,
    ]) {
      expect(resolveMinimumVersions({ APP_MINIMUM_VERSION_IOS: value }).ios).toBeNull()
    }
    expect(warn).toHaveBeenCalledTimes(9)
    expect(warn.mock.calls[0][0]).toContain("APP_MINIMUM_VERSION_IOS")
  })
})

describe("GET /v1/app/minimum-version", () => {
  let server: Server
  let baseUrl: string

  beforeAll(async () => {
    const app = express()
    app.use(
      "/v1/app/minimum-version",
      createMinimumVersionRouter({ ios: "0.0.1+202612031200", android: null }),
    )
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => resolve())
    })
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })

  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))

  it("answers both platforms' minimums, with no key and nothing cached", async () => {
    const res = await fetch(`${baseUrl}/v1/app/minimum-version`)
    expect(res.status).toBe(200)
    expect(res.headers.get("cache-control")).toBe("no-store")
    expect(await res.json()).toEqual({ ios: "0.0.1+202612031200", android: null })
  })

  it("answers only GET", async () => {
    const res = await fetch(`${baseUrl}/v1/app/minimum-version`, { method: "POST" })
    expect(res.status).toBe(404)
  })
})
