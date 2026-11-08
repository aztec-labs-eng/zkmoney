import type { Server } from "node:http"
import type { AddressInfo } from "node:net"
import pg from "pg"
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest"
import { createApp } from "../../app.js"

const metricsKey = "local-storable-text-ingest-key-".repeat(2)
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
let service: Awaited<ReturnType<typeof createApp>>
let server: Server
let url: string

beforeAll(async () => {
  vi.stubEnv("METRICS_KEY", metricsKey)
  vi.stubEnv("ANALYTICS_PEPPER", "local-analytics-pepper-".repeat(3))
  service = await createApp()
  server = service.app.listen(0, "127.0.0.1")
  await new Promise<void>((resolve) => server.once("listening", resolve))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/usage`
})
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve))
  await service.shutdown()
  await pool.end()
  vi.unstubAllEnvs()
})
beforeEach(() => pool.query("TRUNCATE events, error_reports"))

const post = (path: string, body: string) =>
  fetch(`${url}/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-metrics-key": metricsKey },
    body,
  })

const texts = [
  ["a NUL character", "a\u0000b"],
  ["a lone high surrogate", "a\ud800b"],
  ["a lone low surrogate", "a\udc00b"],
] as const
const props = (json: string) => `{"event":"custom_event","props":${json}}`
const placements: [string, string, (json: string) => string][] = [
  ["events", "the event name", (json) => `{"event":${json}}`],
  ["events", "a props value", (json) => props(`{"a":${json}}`)],
  ["events", "a props key", (json) => props(`{${json}:1}`)],
  [
    "events",
    "a value 7900 arrays deep",
    (json) => props(`{"a":${"[".repeat(7_900)}${json}${"]".repeat(7_900)}}`),
  ],
  ["error-reports", "the message", (json) => `{"title":"Unexpected error","message":${json}}`],
]
const cases = texts.flatMap(([label, text]) =>
  placements.map(
    ([path, where, body]) => [path, label, where, body(JSON.stringify(text))] as const,
  ),
)

it.each(cases)("POST /%s answers 400 to %s in %s and stores no row", async (path, _, __, body) => {
  expect((await post(path, body)).status).toBe(400)
  const { rows } = await pool.query(
    "SELECT ((SELECT count(*) FROM events) + (SELECT count(*) FROM error_reports))::int AS stored",
  )
  expect(rows).toEqual([{ stored: 0 }])
})

it("stores well-formed text with a surrogate pair and a control character intact", async () => {
  const text = "é😀\u0001"
  const event = { event: "custom_event", session_id: text, props: { [text]: text } }
  const report = { title: "Unexpected error", message: text }
  expect((await post("events", JSON.stringify(event))).status).toBe(204)
  expect((await post("error-reports", JSON.stringify(report))).status).toBe(204)
  expect((await pool.query("SELECT session_id, payload FROM events")).rows).toEqual([
    { session_id: text, payload: { [text]: text } },
  ])
  expect((await pool.query("SELECT message FROM error_reports")).rows).toEqual([{ message: text }])
})
