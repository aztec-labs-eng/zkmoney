import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { AddressInfo } from "node:net"
import type { Server } from "node:http"
import express from "express"
import { VIEWER_IP_HEADER } from "@obsidion/core/constants"

import { createTransakRouter } from "../../src/routes/transak.js"
import type { Transak } from "../../src/transak.js"

const ORDER_ID = "c7beec21-7ffb-4ca6-82aa-12a39daf6185"

const widgetUrl = vi.fn<Transak["widgetUrl"]>()
const order = vi.fn<Transak["order"]>()

const app = express()
app.use(express.json({ limit: "16kb" }))
app.use("/transak", createTransakRouter({ widgetUrl, order }))
app.use("/transak-off", createTransakRouter(undefined))

let server: Server
let baseUrl: string

beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve())
  })
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))

beforeEach(() => {
  widgetUrl.mockReset()
  order.mockReset()
})

// A unique viewer per request keeps every call under the per-viewer limiters.
let nextIp = 1
const post = (
  path: string,
  body: unknown = {},
  viewerIp: string | undefined = `10.0.0.${nextIp++}`,
) =>
  fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(viewerIp !== undefined && { [VIEWER_IP_HEADER]: viewerIp }),
    },
    body: JSON.stringify(body),
  })

describe("POST /session", () => {
  it("binds the session to the stamped viewer address", async () => {
    widgetUrl.mockResolvedValue("https://global-stg.transak.com/?sessionId=1")
    const res = await post("/transak/session", {}, "203.0.113.7")
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ widgetUrl: "https://global-stg.transak.com/?sessionId=1" })
    expect(widgetUrl).toHaveBeenCalledWith("203.0.113.7")
  })

  it("refuses a request without a usable viewer address", async () => {
    expect((await post("/transak/session", {}, "not-an-ip")).status).toBe(400)
    expect(widgetUrl).not.toHaveBeenCalled()
  })

  it("answers 502 when Transak refuses", async () => {
    widgetUrl.mockResolvedValue(undefined)
    expect((await post("/transak/session")).status).toBe(502)
  })

  it("answers 503 when unconfigured", async () => {
    expect((await post("/transak-off/session")).status).toBe(503)
  })
})

describe("POST /order", () => {
  it("returns the order", async () => {
    order.mockResolvedValue({ status: "COMPLETED", fiatAmount: 11, fiatCurrency: "EUR" })
    const res = await post("/transak/order", { orderId: ORDER_ID })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ status: "COMPLETED", fiatAmount: 11, fiatCurrency: "EUR" })
    expect(order).toHaveBeenCalledWith(ORDER_ID)
  })

  it("refuses anything but an order id, so nothing reaches Transak's path", async () => {
    const res = await post("/transak/order", { orderId: "../refresh-token" })
    expect(res.status).toBe(400)
    expect(order).not.toHaveBeenCalled()
  })

  it("answers 502 when the read fails", async () => {
    order.mockResolvedValue(undefined)
    expect((await post("/transak/order", { orderId: ORDER_ID })).status).toBe(502)
  })

  it("answers 503 when unconfigured", async () => {
    expect((await post("/transak-off/order", { orderId: ORDER_ID })).status).toBe(503)
  })
})
