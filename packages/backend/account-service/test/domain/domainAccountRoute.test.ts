import express, { type Express } from "express"
import { describe, expect, it } from "vitest"
import type { Address } from "viem"

import { HttpError } from "../../src/httpError.js"
import type { DomainService } from "../../src/services/domain/domain_service.js"
import { createDomainRouter } from "../../src/services/domain/router.js"
import { disabledLimiters } from "../harness/limiters.js"
import { withServer } from "../harness/withServer.js"

const BOOTSTRAP = "0xABebE3ce3c1382633b13f0EE11e3E07CbA852C58"
const PREDICTED = "0x723d5b12Ed8E61334199BFa29d0CC2B0BCfcd921"

function appWith(predictAccount: (bootstrap: Address) => Address): Express {
  const service = { predictAccount } as unknown as DomainService
  const app = express()
  app.use(express.json())
  app.use(
    "/domain",
    createDomainRouter(service, { testMode: true, verifiers: [] }, disabledLimiters()),
  )
  return app
}

describe("GET /domain/account", () => {
  it("answers the OxideAccount predicted for a bootstrap EOA without a credential", async () => {
    const calls: Address[] = []
    const app = appWith((bootstrap) => {
      calls.push(bootstrap)
      return PREDICTED as Address
    })
    await withServer(app, async (base) => {
      const res = await fetch(`${base}/domain/account?bootstrap=${BOOTSTRAP}`)
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ account: PREDICTED })
    })
    expect(calls).toEqual([BOOTSTRAP])
  })

  it("rejects a malformed bootstrap before reaching the service", async () => {
    const app = appWith(() => {
      throw new Error("must not be called")
    })
    await withServer(app, async (base) => {
      expect((await fetch(`${base}/domain/account?bootstrap=0xshort`)).status).toBe(400)
      expect((await fetch(`${base}/domain/account`)).status).toBe(400)
    })
  })

  it("relays the service's 503 when no account factory is configured", async () => {
    const app = appWith(() => {
      throw new HttpError(503, "account factory not configured")
    })
    await withServer(app, async (base) => {
      const res = await fetch(`${base}/domain/account?bootstrap=${BOOTSTRAP}`)
      expect(res.status).toBe(503)
      expect(await res.json()).toMatchObject({ error: expect.stringContaining("factory") })
    })
  })
})
