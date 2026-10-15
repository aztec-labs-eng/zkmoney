import { createServer, type IncomingMessage, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest"

import { posthogFactsSender } from "../src/analytics/posthogFacts.js"

const event = {
  event: "account_tag_drawn",
  uuid: "u",
  timestamp: "2026-10-15T00:00:00.000Z",
  properties: {},
}
let reply: (res: import("node:http").ServerResponse) => void
let received: {
  url: string
  body: { api_key: string; batch: { properties: Record<string, unknown> }[] }
}[]
let server: Server
let host: string

const read = (req: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let data = ""
    req.on("data", (chunk) => (data += chunk))
    req.on("end", () => resolve(data))
  })

beforeAll(async () => {
  server = createServer(async (req, res) => {
    received.push({ url: req.url!, body: JSON.parse((await read(req)) || "{}") })
    reply(res)
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))
beforeEach(() => {
  received = []
  reply = (res) => res.writeHead(200, { "content-type": "application/json" }).end('{"status":"Ok"}')
})

const env = (tier: string) => ({
  OBSIDION_TIER: tier,
  POSTHOG_STAGING_API_KEY: "staging-key",
  POSTHOG_PRODUCTION_API_KEY: "production-key",
  POSTHOG_HOST: `${host}/`,
})

it("sends prod with the production key and every other tier with the staging key", async () => {
  await posthogFactsSender(env("prod"))!([event])
  await posthogFactsSender(env("staging"))!([event])
  await posthogFactsSender(env("dev"))!([event])
  expect(
    received.map((r) => [r.url, r.body.api_key, r.body.batch[0]!.properties.metrics_environment]),
  ).toEqual([
    ["/batch/", "production-key", "production"],
    ["/batch/", "staging-key", "staging"],
    ["/batch/", "staging-key", "staging"],
  ])
})

it("is off without a key for the tier", () => {
  expect(
    posthogFactsSender({ OBSIDION_TIER: "prod", POSTHOG_STAGING_API_KEY: "staging-key" }),
  ).toBeNull()
  expect(
    posthogFactsSender({ OBSIDION_TIER: "staging", POSTHOG_PRODUCTION_API_KEY: "k" }),
  ).toBeNull()
})

it("rejects a batch PostHog did not acknowledge", async () => {
  const send = posthogFactsSender(env("staging"))!
  reply = (res) => res.writeHead(503).end()
  await expect(send([event])).rejects.toThrow("503")
  reply = (res) => res.writeHead(200).end("<html>login</html>")
  await expect(send([event])).rejects.toThrow("not acknowledged")
  reply = (res) => res.writeHead(302, { location: `${host}/elsewhere` }).end()
  await expect(send([event])).rejects.toThrow()
  expect(received.map((r) => r.url)).toEqual(["/batch/", "/batch/", "/batch/"])
})
