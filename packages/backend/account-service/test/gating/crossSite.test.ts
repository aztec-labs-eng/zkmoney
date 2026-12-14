import express from "express"
import { describe, expect, it } from "vitest"

import { refuseCrossSite } from "../../src/gating/crossSite.js"
import { withServer } from "../harness/withServer.js"

const app = express()
  .use(refuseCrossSite)
  .all("/domain/sign", (_req, res) => {
    res.sendStatus(200)
  })

async function send(method: string, origin?: string): Promise<Response> {
  let response: Response | undefined
  await withServer(app, async (base) => {
    response = await fetch(`${base}/domain/sign`, {
      method,
      headers: origin === undefined ? {} : { origin },
    })
  })
  return response!
}

describe("a POST", () => {
  it.each([
    "https://wallet.zk.money",
    "https://zk.money",
    "https://launch.zk.money",
    "https://wallet.staging.zk.money",
    "https://wallet-pr-12.preview.zk.money",
    "zkm-engine://app",
    "https://appassets.androidplatform.net",
  ])("from %s reaches the route", async (origin) => {
    expect((await send("POST", origin)).status).toBe(200)
  })

  it("with no Origin, as a server sends it, reaches the route", async () => {
    expect((await send("POST")).status).toBe(200)
  })

  it.each([
    "https://evil.example",
    "http://wallet.zk.money",
    "https://evilzk.money",
    "https://wallet.zk.money.evil.example",
    "https://wallet.zk.money/",
    "https://wallet.zk.money, https://evil.example",
    "zkm-engine://app.evil.example",
    "https://appassets.androidplatform.net.evil.example",
    "null",
    "",
  ])("from %j is refused", async (origin) => {
    const response = await send("POST", origin)
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: "cross-site request refused" })
  })
})

describe("a read from another site", () => {
  it.each(["GET", "HEAD", "OPTIONS"])("%s reaches the route", async (method) => {
    expect((await send(method, "https://evil.example")).status).toBe(200)
  })
})
