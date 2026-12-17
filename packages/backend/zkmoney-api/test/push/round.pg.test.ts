/** One push round against a local fake of APNs: which rows it deletes and when it sends nothing. */
import { generateKeyPairSync } from "node:crypto"
import { createServer, type Http2Server } from "node:http2"
import type { AddressInfo } from "node:net"
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest"
import { createPool } from "../../src/db/pool.js"
import { createApnsClient } from "../../src/push/apns.js"
import { runRound } from "../../src/push/round.js"

const pool = createPool()
const key = generateKeyPairSync("ec", { namedCurve: "P-256" })
  .privateKey.export({ type: "pkcs8", format: "pem" })
  .toString()

/** Answers per token; a token missing from the map gets 200. */
let answers: Map<string, { status: number; reason: string; before?: () => Promise<unknown> }>
let requests: string[]
let fake: Http2Server
let apns: ReturnType<typeof createApnsClient>

beforeAll(async () => {
  fake = createServer((request, response) => {
    const token = request.url.split("/").pop()!
    requests.push(token)
    const answer = answers.get(token)
    void (answer?.before?.() ?? Promise.resolve()).then(() => {
      if (!answer) return response.writeHead(200).end()
      response.writeHead(answer.status).end(JSON.stringify({ reason: answer.reason }))
    })
  })
  await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve))
  const host = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`
  apns = createApnsClient({
    teamId: "TEAM",
    topic: "money.zk.mobile",
    environments: { sandbox: { host, key, keyId: "KEY" } },
  })
})

afterAll(async () => {
  await pool.end()
  await new Promise((resolve) => fake.close(resolve))
})

beforeEach(async () => {
  answers = new Map()
  requests = []
  await pool.query("TRUNCATE push_devices")
  await pool.query("UPDATE push_rounds SET started_at = 'epoch'")
})

async function register(...tokens: string[]): Promise<void> {
  for (const token of tokens) {
    await pool.query(
      `INSERT INTO push_devices (token, environment, attest_key_id, attest_key, attest_counter)
       VALUES ($1, 'sandbox', $1, '\\x00', 0)`,
      [token],
    )
  }
}

const tokens = async () =>
  (await pool.query<{ token: string }>("SELECT token FROM push_devices ORDER BY token")).rows.map(
    (row) => row.token,
  )

it("deletes a token APNs calls unregistered unless it registered again during the round", async () => {
  await register("gone", "kept", "renewed", "also-kept")
  answers.set("gone", { status: 410, reason: "Unregistered" })
  answers.set("renewed", {
    status: 410,
    reason: "Unregistered",
    before: () =>
      pool.query(
        "UPDATE push_devices SET revision = nextval('push_devices_revision_seq') WHERE token = 'renewed'",
      ),
  })

  await runRound(pool, apns, 20)

  expect(await tokens()).toEqual(["also-kept", "kept", "renewed"])
})

it.each(["DeviceTokenNotForTopic", "BadDeviceToken"])(
  "deletes nothing when every push is answered %s",
  async (reason) => {
    await register("a", "b", "c")
    for (const token of ["a", "b", "c"]) answers.set(token, { status: 400, reason })

    await runRound(pool, apns, 20)

    expect(await tokens()).toEqual(["a", "b", "c"])
  },
)

it("sends nothing in a second round inside the interval", async () => {
  await register("a")
  await runRound(pool, apns, 20)
  requests = []

  await runRound(pool, apns, 20)

  expect(requests).toEqual([])
})
