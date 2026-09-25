import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { AddressInfo } from "node:net"
import type { Server } from "node:http"
import express from "express"

import { createEventsRouter } from "../src/routes/events.js"
import type { Pool } from "../src/db/pool.js"

// Route-level coverage without a live Postgres: a stub pool captures the INSERT.
const query = vi.fn(async () => ({ rows: [] }))
const pool = { query } as unknown as Pool

const app = express()
// Mirrors app.ts: text/plain parses as JSON for the paylink-web landing ping.
app.use(express.json({ limit: "16kb", type: ["application/json", "text/plain"] }))
app.use("/events", createEventsRouter(pool))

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
  query.mockClear()
})

const post = (body: unknown) =>
  fetch(`${baseUrl}/events`, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": "test-agent/1.0" },
    body: JSON.stringify(body),
  })

describe("POST /events", () => {
  it("accepts a valid event with 204 and inserts the row", async () => {
    const res = await post({
      event: "onboarding_started",
      session_id: "s1",
      platform: "web",
      props: { a: 1 },
    })
    expect(res.status).toBe(204)
    expect(query).toHaveBeenCalledOnce()
    const [sql, params] = query.mock.calls[0] as unknown as [string, unknown[]]
    expect(sql).toContain("INSERT INTO events")
    expect(params).toEqual(["onboarding_started", "s1", "web", null, "test-agent/1.0", '{"a":1}'])
  })

  it("rejects an invalid body with 400 and no insert", async () => {
    const res = await post({})
    expect(res.status).toBe(400)
    expect(query).not.toHaveBeenCalled()
  })

  it("accepts the text/plain body the landing ping arrives as", async () => {
    const res = await fetch(`${baseUrl}/events`, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({
        event: "paylink_landing_view",
        platform: "paylink-web",
        props: { path: "/claim" },
      }),
    })
    expect(res.status).toBe(204)
    const [, params] = query.mock.calls[0] as unknown as [string, unknown[]]
    expect(params[0]).toBe("paylink_landing_view")
    expect(params[1]).toBeNull() // no session id, by design
  })

  it("maps an insert failure to a generic 500 without leaking detail", async () => {
    query.mockRejectedValueOnce(new Error("connect ECONNREFUSED postgres:5432 password=hunter2"))
    const res = await post({ event: "e" })
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: "internal error" })
  })

  it("forwards to PostHog after the insert, keyed by the client analytics id", async () => {
    const capture = vi.fn()
    const app2 = express()
    app2.use(express.json())
    app2.use(
      "/events",
      createEventsRouter(pool, {
        capture,
      } as unknown as import("../src/posthog/forwarder.js").PosthogForwarder),
    )
    const server2 = await new Promise<Server>((resolve) => {
      const s = app2.listen(0, () => resolve(s))
    })
    try {
      const port = (server2.address() as AddressInfo).port
      const post2 = (body: unknown) =>
        fetch(`http://127.0.0.1:${port}/events`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        })
      const sid = "3b9f2c1a-4d5e-4f60-8a7b-9c0d1e2f3a4b"
      const res = await post2({
        event: "send_submitted",
        session_id: sid,
        platform: "web",
        app_version: "dev",
        props: {
          duration_ms: 1234.6, // rounded server-side
          amount_bucket: "<50",
          email_locked: false,
          code: "tag_taken",
          unknown_key: "anything", // key not in the schema
          stage: "dGVzdGV4ZmlsdA", // allowlisted key, out-of-enum (base64-shaped) value
          reason: "alice", // allowlisted key, out-of-enum (name-shaped) value
          action: "smuggledtag", // allowlisted key, out-of-enum value
          flavor: "carrier-pigeon", // enum key, out-of-enum value
          notes_used: Number.POSITIVE_INFINITY, // int key, unbounded
          l1_wait_ms: -5, // int key, negative
        },
      })
      expect(res.status).toBe(204)
      // Positive boundary: each value must fit its key's declared domain.
      expect(capture).toHaveBeenCalledWith({
        event: "send_submitted",
        distinctId: sid,
        properties: {
          duration_ms: 1235,
          amount_bucket: "<50",
          email_locked: false,
          code: "tag_taken",
          platform: "web",
          app_version: "dev",
        },
      })

      // Claim outcomes retain their flow for the Proving health breakdown.
      capture.mockClear()
      for (const event of ["proving_cancelled", "proving_abandoned"]) {
        const res = await post2({
          event,
          session_id: sid,
          platform: "web",
          props: { flow: "paylink-claim-l1", stage: "building" },
        })
        expect(res.status).toBe(204)
        expect(capture).toHaveBeenLastCalledWith({
          event,
          distinctId: sid,
          properties: { flow: "paylink-claim-l1", stage: "building", platform: "web" },
        })
      }

      // Hostile envelope: forged identifiers degrade to anonymous / drop, never smuggle content.
      // A 0x address is not a UUID; "paylink-web/1"-style versions and free-text platforms drop.
      capture.mockClear()
      await post2({
        event: "send_submitted",
        session_id: "0x" + "ab".repeat(20),
        platform: "web\nweird",
        app_version: "smuggle@1.2.3",
      })
      expect(capture).toHaveBeenCalledWith({
        event: "send_submitted",
        distinctId: "anonymous",
        properties: {},
      })

      // The vocabulary the wallet emits today forwards intact: the admission-gate check, the
      // nameless-wallet discriminator, and the oxide stage names.
      capture.mockClear()
      await post2({
        event: "onboarding_handle_checked",
        session_id: sid,
        props: { duration_ms: 10, claim_status: "reserved" },
      })
      await post2({
        event: "onboarding_completed",
        session_id: sid,
        props: { total_duration_ms: 10, named: false },
      })
      await post2({
        event: "deposit_address_shown",
        session_id: sid,
        props: { pooled: true },
      })
      await post2({
        event: "deposit_funded",
        session_id: sid,
        props: { funding: "external", amount_bucket: "<50" },
      })
      await post2({
        event: "action_failed",
        session_id: sid,
        props: {
          action: "unlock_access",
          code: "unknown",
          stage: "derive",
          mode: "enter",
          reason: "registration",
        },
      })
      await post2({
        event: "withdraw_finalization_ready",
        session_id: sid,
        props: { since_confirm_ms: 60_000 },
      })
      await post2({
        event: "action_failed",
        session_id: sid,
        props: { action: "enter", code: "unknown" },
      })
      await post2({
        event: "screening_blocked",
        session_id: sid,
        props: { flow: "deposit-exit" },
      })
      expect(capture.mock.calls.map((c) => c[0].properties)).toEqual([
        { duration_ms: 10, claim_status: "reserved" },
        { total_duration_ms: 10, named: false },
        { pooled: true },
        { funding: "external", amount_bucket: "<50" },
        {
          action: "unlock_access",
          code: "unknown",
          stage: "derive",
          mode: "enter",
          reason: "registration",
        },
        { since_confirm_ms: 60_000 },
        { action: "enter", code: "unknown" },
        { flow: "deposit-exit" },
      ])

      // The campaign waitlist pings (ULT-774) forward intact: identifier-free (no session_id ⇒
      // anonymous), platform campaign-web, closed prop sets.
      capture.mockClear()
      await post2({
        event: "campaign_landing_view",
        platform: "campaign-web",
        app_version: "1",
        props: { source: "x-post", page: "invite" },
      })
      await post2({
        event: "campaign_name_checked",
        platform: "campaign-web",
        app_version: "1",
        props: { status: "available" },
      })
      await post2({
        event: "campaign_reserved",
        platform: "campaign-web",
        app_version: "1",
        props: { fee_waived: true },
      })
      await post2({
        event: "campaign_reserve_failed",
        platform: "campaign-web",
        app_version: "1",
        props: { code: "passkey_cancelled" },
      })
      await post2({
        event: "campaign_launch_app_clicked",
        platform: "campaign-web",
        app_version: "1",
      })
      // A reminder email click and the sign-in view it leads a sessionless browser to (ULT-1048);
      // launch-campaign-web's reminderClick test pins these bodies.
      await post2({
        event: "campaign_reminder_clicked",
        platform: "campaign-web",
        app_version: "1",
        props: { source: "email" },
      })
      await post2({
        event: "campaign_signin_view",
        platform: "campaign-web",
        app_version: "1",
        props: { source: "email" },
      })
      expect(capture.mock.calls.map((c) => c[0])).toEqual([
        {
          event: "campaign_landing_view",
          distinctId: "anonymous",
          properties: {
            source: "x-post",
            page: "invite",
            platform: "campaign-web",
            app_version: "1",
          },
        },
        {
          event: "campaign_name_checked",
          distinctId: "anonymous",
          properties: { status: "available", platform: "campaign-web", app_version: "1" },
        },
        {
          event: "campaign_reserved",
          distinctId: "anonymous",
          properties: { fee_waived: true, platform: "campaign-web", app_version: "1" },
        },
        {
          event: "campaign_reserve_failed",
          distinctId: "anonymous",
          properties: { code: "passkey_cancelled", platform: "campaign-web", app_version: "1" },
        },
        {
          event: "campaign_launch_app_clicked",
          distinctId: "anonymous",
          properties: { platform: "campaign-web", app_version: "1" },
        },
        {
          event: "campaign_reminder_clicked",
          distinctId: "anonymous",
          properties: { source: "email", platform: "campaign-web", app_version: "1" },
        },
        {
          event: "campaign_signin_view",
          distinctId: "anonymous",
          properties: { source: "email", platform: "campaign-web", app_version: "1" },
        },
      ])

      // ULT-777 vocabulary forwards intact: the campaign crossing, the admission gate, and the
      // registration-deposit funnel.
      capture.mockClear()
      await post2({
        event: "onboarding_started",
        session_id: sid,
        props: { has_claim_link: true, entry: "campaign" },
      })
      await post2({
        event: "admission_checked",
        session_id: sid,
        props: { outcome: "queued", surface: "enter" },
      })
      await post2({
        event: "registration_terms_accepted",
        session_id: sid,
        props: { fee_waived: true, deposit_intent: false },
      })
      await post2({
        event: "registration_deposit_funded",
        session_id: sid,
        props: { duration_ms: 45_000 },
      })
      await post2({
        event: "registration_lapsed",
        session_id: sid,
        props: { phase: "awaiting_deposit" },
      })
      await post2({
        event: "onboarding_completed",
        session_id: sid,
        props: { total_duration_ms: 10, named: true, fee_waived: false },
      })
      await post2({
        event: "action_failed",
        session_id: sid,
        props: { action: "admission_check", code: "admission_unreachable" },
      })
      expect(capture.mock.calls.map((c) => c[0].properties)).toEqual([
        { has_claim_link: true, entry: "campaign" },
        { outcome: "queued", surface: "enter" },
        { fee_waived: true, deposit_intent: false },
        { duration_ms: 45_000 },
        { phase: "awaiting_deposit" },
        { total_duration_ms: 10, named: true, fee_waived: false },
        { action: "admission_check", code: "admission_unreachable" },
      ])

      // The shown lap carries which schedule the ask was quoted on; a value outside the schedule
      // vocabulary drops like any other out-of-enum value.
      capture.mockClear()
      await post2({
        event: "registration_deposit_shown",
        session_id: sid,
        props: { kind: "earned_tag" },
      })
      await post2({
        event: "registration_deposit_shown",
        session_id: sid,
        props: { kind: "smuggled_schedule" },
      })
      expect(capture.mock.calls.map((c) => c[0].properties)).toEqual([{ kind: "earned_tag" }, {}])

      // Find my passkey by tag: the resolved lookup, the by-tag action and every outcome code
      // forward intact; a tag, credential id or address riding along is stripped.
      capture.mockClear()
      await post2({
        event: "passkey_by_tag_lookup_resolved",
        session_id: sid,
        props: { more_keys: true, tag: "alice", l2Address: "0x" + "ac".repeat(32) },
      })
      const byTagCodes = [
        "passkey_wrong_device",
        "passkey_device_bound",
        "passkey_no_wallet",
        "passkey_unsupported_provider",
        "passkey_phone_unreachable",
        "passkey_prompt_closed",
        "bytag_tag_not_found",
        "bytag_stale_rollup",
        "bytag_no_key_installed",
        "bytag_key_unreadable",
        "bytag_lookup_failed",
        "bytag_not_reproduced_here",
        "bytag_different_passkey",
        "bytag_inconclusive",
        "passkey_not_on_device",
        "passkey_wrong_credential",
        "registry_unanchored",
        "passkey_key_mismatch",
      ]
      for (const code of byTagCodes) {
        await post2({
          event: "action_failed",
          session_id: sid,
          props: { action: "enter:by-tag", code, credentialId: "cred-alice" },
        })
      }
      expect(capture.mock.calls.map((c) => c[0].properties)).toEqual([
        { more_keys: true },
        ...byTagCodes.map((code) => ({ action: "enter:by-tag", code })),
      ])

      // A creation the browser mislabelled and left incomplete keeps its own code.
      capture.mockClear()
      await post2({
        event: "action_failed",
        session_id: sid,
        props: { action: "create_account", code: "passkey_incomplete_creation" },
      })
      expect(capture.mock.calls.map((c) => c[0].properties)).toEqual([
        { action: "create_account", code: "passkey_incomplete_creation" },
      ])

      // Retired names never leave: replaced/removed events and pruned enum values stay in Postgres.
      capture.mockClear()
      await post2({ event: "onboarding_signin_completed", session_id: sid })
      await post2({ event: "onboarding_email_step", session_id: sid })
      expect(capture).not.toHaveBeenCalled()
      await post2({
        event: "action_failed",
        session_id: sid,
        // "create" is an onboarding mode, never an action value ("enter" is both — a mode AND
        // EnterAppScreen's live action); "rejected" was never an analytics reason; "ellipsis" was
        // a flow value with no emitter; retry has no prop emitter.
        props: {
          action: "create",
          code: "handle_missing",
          mode: "reuse",
          stage: "sponsor",
          reason: "rejected",
          flow: "ellipsis",
          retry: true,
        },
      })
      expect(capture).toHaveBeenCalledWith({
        event: "action_failed",
        distinctId: sid,
        properties: {},
      })

      // Unknown event names land in Postgres (lenient ingest) but are never exported.
      capture.mockClear()
      expect((await post2({ event: "totally_unknown_event" })).status).toBe(204)
      expect(capture).not.toHaveBeenCalled()

      // A failed insert must not forward — Postgres is authoritative.
      capture.mockClear()
      query.mockRejectedValueOnce(new Error("down"))
      await post2({ event: "send_submitted" })
      expect(capture).not.toHaveBeenCalled()
    } finally {
      await new Promise<void>((resolve) => server2.close(() => resolve()))
    }
  })

  // Last: the limiter counts every request this file has sent from 127.0.0.1.
  it("rate limits past the per-IP threshold", async () => {
    let last = 0
    for (let i = 0; i < 125; i++) {
      last = (await post({ event: "rate_probe" })).status
    }
    expect(last).toBe(429)
  })
})
