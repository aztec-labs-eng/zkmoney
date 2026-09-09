import express from "express"
import { describe, expect, it } from "vitest"

import { createApp } from "../app.js"
import { testConfig } from "./harness/config.js"
import { withServer } from "./harness/withServer.js"

describe("createApp", () => {
  it("serves health and mounts /auth", async () => {
    const { app, shutdown } = await createApp(testConfig())
    try {
      await withServer(app, async (base) => {
        const health = await (await fetch(`${base}/health`)).json()
        expect(health).toMatchObject({
          status: "ok",
          mailbox: "payables@acme.test",
          tenant: "acme",
        })
        const start = await fetch(`${base}/auth/google/start`, { redirect: "manual" })
        expect(start.status).toBe(302)
      })
    } finally {
      await shutdown()
    }
  })

  it("mounts what the router seam hands it", async () => {
    const { app, shutdown } = await createApp(testConfig(), ({ config }) => {
      const router = express.Router()
      router.get("/query", (_req, res) => res.json({ query: config.scan.query }))
      return { "/scan": router }
    })
    try {
      await withServer(app, async (base) => {
        expect(await (await fetch(`${base}/scan/query`)).json()).toEqual({
          query: testConfig().scan.query,
        })
      })
    } finally {
      await shutdown()
    }
  })

  it("503s mutating routes while frozen, and keeps reads live", async () => {
    const { app, shutdown } = await createApp(testConfig({ freeze: true }))
    try {
      await withServer(app, async (base) => {
        expect((await fetch(`${base}/health`)).status).toBe(200)
        const revoke = await fetch(`${base}/auth/revoke`, { method: "POST" })
        expect(revoke.status).toBe(503)
      })
    } finally {
      await shutdown()
    }
  })
})
