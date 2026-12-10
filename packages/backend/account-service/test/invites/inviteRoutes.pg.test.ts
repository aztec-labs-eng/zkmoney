import { createHash } from "node:crypto"
import express from "express"
import { afterAll, beforeEach, expect, it } from "vitest"
import { privateKeyToAccount } from "viem/accounts"
import type { Address, Hex } from "viem"

import { createAccountNamedReader } from "../../src/clients.js"
import { createPool } from "../../src/db/pool.js"
import {
  BOOTSTRAP_SIGNATURE_HEADER,
  BootstrapKeyCredential,
} from "../../src/gating/bootstrapKeyCredential.js"
import { INVITE_PREIMAGE, createInviteRouter } from "../../src/invites/router.js"
import { PgInviteStore } from "../../src/invites/PgInviteStore.js"
import { IdentityHasher } from "../../src/stores/identityHash.js"
import { PROVIDER_KEY, consoleOutput, failedProviderRead } from "../harness/failingProvider.js"
import { disabledLimiters } from "../harness/limiters.js"
import { withServer } from "../harness/withServer.js"

const pool = createPool()
const [inviter, friend] = ["41", "42"].map((b) => privateKeyToAccount(`0x${b.repeat(32)}` as Hex))
const gate = { testMode: false, verifiers: [new BootstrapKeyCredential()] }
const app = express().use(express.json())
const store = new PgInviteStore(pool, new IdentityHasher("test-pepper"))
const named = new Set<string>()
const registered = async (subject: string) => named.has(subject)
app.use("/domain", createInviteRouter(store, gate, disabledLimiters(), registered))

type Route = "CODE" | "ATTRIBUTE" | "STATUS"
const PATHS = { CODE: "invite", ATTRIBUTE: "invite/attribute", STATUS: "invite/status" }

async function call(base: string, signer: typeof inviter, route: Route, over = {}) {
  const fields = {
    keyId: signer.address.toLowerCase(),
    timestamp: Math.floor(Date.now() / 1000),
    ...over,
  } as { keyId: string; timestamp: number; code?: string }
  const preimage = INVITE_PREIMAGE(route, fields.keyId, fields.timestamp, fields.code)
  const hash = createHash("sha256").update(preimage).digest()
  const signature = await signer.sign({ hash: `0x${hash.toString("hex")}` })
  const headers = { "content-type": "application/json", [BOOTSTRAP_SIGNATURE_HEADER]: signature }
  const query = route === "ATTRIBUTE" ? "" : `?keyId=${fields.keyId}&timestamp=${fields.timestamp}`
  const res = await fetch(`${base}/domain/${PATHS[route]}${query}`, {
    method: route === "ATTRIBUTE" ? "POST" : "GET",
    headers,
    ...(route === "ATTRIBUTE" ? { body: JSON.stringify(fields) } : {}),
  })
  return { status: res.status, json: (await res.json()) as Record<string, unknown> }
}

beforeEach(() => {
  named.clear()
  return pool.query("TRUNCATE invite_codes, referrals")
})
afterAll(() => pool.end())

it("serves the signer's code, attribution and status", () =>
  withServer(app, async (base) => {
    const { json } = await call(base, inviter, "CODE")
    expect((await call(base, inviter, "CODE")).json).toEqual(json)
    const attributed = await call(base, friend, "ATTRIBUTE", { code: json.code })
    expect(attributed.json).toEqual({ attributed: true })
    expect((await call(base, inviter, "STATUS")).json).toEqual({ pending: 1, credited: 0 })
  }))

it("refuses another key, a stale timestamp, a self-referral and a registered invitee", () =>
  withServer(app, async (base) => {
    const { code } = (await call(base, inviter, "CODE")).json
    const forged = { code, keyId: friend.address.toLowerCase() }
    expect((await call(base, inviter, "ATTRIBUTE", forged)).status).toBe(401)
    expect((await call(base, friend, "STATUS", { timestamp: 1 })).status).toBe(401)
    expect((await call(base, inviter, "ATTRIBUTE", { code })).status).toBe(403)
    named.add(friend.address.toLowerCase())
    expect((await call(base, friend, "ATTRIBUTE", { code })).status).toBe(409)
    expect((await pool.query("SELECT 1 FROM referrals")).rowCount).toBe(0)
  }))

it("mints no code under a freeze, while status still reads", () => {
  const frozen = express().use(express.json())
  frozen.use("/domain", createInviteRouter(store, gate, disabledLimiters(), registered, true))
  return withServer(frozen, async (base) => {
    expect((await call(base, inviter, "CODE")).status).toBe(503)
    expect((await call(base, inviter, "STATUS")).json).toEqual({ pending: 0, credited: 0 })
    expect((await pool.query("SELECT 1 FROM invite_codes")).rowCount).toBe(0)
  })
})

it("answers 500 with no provider key in the logs when the invitee's registry read fails", async () => {
  const registry = `0x${"11".repeat(20)}` as Address
  const failure = await failedProviderRead((client) =>
    createAccountNamedReader(client, registry)(friend.address),
  )
  const failing = express().use(express.json())
  failing.use(
    "/domain",
    createInviteRouter(store, gate, disabledLimiters(), () => Promise.reject(failure)),
  )
  let attributed: Awaited<ReturnType<typeof call>> | undefined
  const logs = await consoleOutput(() =>
    withServer(failing, async (base) => {
      const { code } = (await call(base, inviter, "CODE")).json
      attributed = await call(base, friend, "ATTRIBUTE", { code })
    }),
  )
  expect(attributed).toEqual({ status: 500, json: { error: "internal error" } })
  expect(logs).toMatch(/^\[domain\/invite\/attribute\] error: [^]*compute units per second/m)
  expect(logs).not.toContain(PROVIDER_KEY)
})
