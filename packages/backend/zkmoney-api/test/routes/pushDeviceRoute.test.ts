import type { AddressInfo } from "node:net"
import type { Server } from "node:http"
import express from "express"
import type { Pool } from "pg"
import { afterAll, beforeAll, expect, it } from "vitest"

import { createPushDeviceRouter } from "../../src/routes/pushDevice.js"

let server: Server
let baseUrl: string

beforeAll(async () => {
  const app = express()
  app.use(express.json())
  // Push off: PUT answers 503 without touching the database.
  app.use("/push-device", createPushDeviceRouter({} as Pool, { acceptDevelopment: false, cap: 1 }))
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve())
  })
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))

const remaining = async (viewerAddress: string, spoofedIp: string) => {
  const res = await fetch(`${baseUrl}/push-device`, {
    method: "PUT",
    headers: {
      "content-type": "application/json",
      "cloudfront-viewer-address": viewerAddress,
      "x-obsidion-viewer-ip": spoofedIp,
    },
    body: JSON.stringify({ token: "aa".repeat(32), keyId: "k", assertion: "a" }),
  })
  return Number(res.headers.get("ratelimit-remaining"))
}

it("keys the rate limit on the CloudFront viewer address, not a caller's viewer-ip header", async () => {
  const first = await remaining("198.51.100.1:443", "203.0.113.1")
  expect(await remaining("198.51.100.1:443", "203.0.113.2")).toBe(first - 1)
  expect(await remaining("198.51.100.2:443", "203.0.113.1")).toBe(first)
})
