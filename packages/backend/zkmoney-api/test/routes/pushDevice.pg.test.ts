/**
 * The push-device route on real PostgreSQL: an install's assertion signs its token and counter, so
 * a replay or a swapped token is refused, and a new token replaces the install's old one.
 */
import { createHash } from "node:crypto"
import type { AddressInfo } from "node:net"
import type { Server } from "node:http"
import express from "express"
import pg from "pg"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { createPushDeviceRouter } from "../../src/routes/pushDevice.js"
import {
  TEST_APP_ID,
  generateAssertion,
  generateAttestation,
  getTestRootCaPem,
} from "../appAttest/fixtures/generateAttestFixture.js"

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
let server: Server
let baseUrl: string

beforeAll(async () => {
  const app = express()
  app.use(express.json())
  app.use(
    "/push-device",
    createPushDeviceRouter(pool, {
      appId: TEST_APP_ID,
      acceptDevelopment: false,
      cap: 100,
      rootCaPem: await getTestRootCaPem(),
    }),
  )
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve())
  })
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
  await pool.end()
})

beforeEach(async () => {
  await pool.query("TRUNCATE push_devices")
})

const sha256 = (s: string) => createHash("sha256").update(s).digest()
const TOKEN_A = "aa".repeat(32)
const TOKEN_B = "bb".repeat(32)

/** The body a fresh install sends: an attestation of its key and an assertion over `signed`. */
async function firstBody(signed: string, counter = 1) {
  const keyId = (await generateAttestation(Buffer.alloc(32))).keyId
  const { attestation } = await generateAttestation(
    sha256(`zk.money push-device attest v1\n${keyId}`),
  )
  const assertion = await generateAssertion(sha256(`zk.money push-device v1\n${signed}`), counter)
  return { keyId, attestation, assertion }
}

const put = (body: object) =>
  fetch(`${baseUrl}/push-device`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })

describe("PUT /push-device", () => {
  it("refuses a replayed request", async () => {
    const body = { token: TOKEN_A, ...(await firstBody(TOKEN_A)) }
    expect((await put(body)).status).toBe(204)
    expect((await put(body)).status).toBe(401)
  })

  it("refuses a token the assertion did not sign", async () => {
    expect((await put({ token: TOKEN_B, ...(await firstBody(TOKEN_A)) })).status).toBe(401)
  })

  it("replaces a known install's token with its new one", async () => {
    const first = await firstBody(TOKEN_A)
    expect((await put({ token: TOKEN_A, ...first })).status).toBe(204)
    const assertion = await generateAssertion(sha256(`zk.money push-device v1\n${TOKEN_B}`), 2)
    expect((await put({ token: TOKEN_B, keyId: first.keyId, assertion })).status).toBe(204)
    const { rows } = await pool.query("SELECT token FROM push_devices")
    expect(rows).toEqual([{ token: TOKEN_B }])
  })
})

describe("push_devices grants", () => {
  it("are closed to zkmoney_reporting", async () => {
    const { rows } = await pool.query(
      "SELECT has_table_privilege('zkmoney_reporting', 'push_devices', 'SELECT') AS can",
    )
    expect(rows[0].can).toBe(false)
  })
})
