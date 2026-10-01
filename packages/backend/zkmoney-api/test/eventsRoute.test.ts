import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { AddressInfo } from "node:net"
import type { Server } from "node:http"
import express from "express"

import { EventSchema, createEventsRouter } from "../src/routes/events.js"
import type { Pool } from "../src/db/pool.js"
import { PosthogForwarder } from "../src/posthog/forwarder.js"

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
      // A reminder email click (ULT-1048); launch-campaign-web's reminderClick test pins this body.
      await post2({
        event: "campaign_reminder_clicked",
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
      ])

      // The in-app browser card: shown and tapped forward every value of their closed props; a
      // value outside a set is dropped and the event still forwards.
      capture.mockClear()
      await post2({
        event: "campaign_in_app_shown",
        platform: "campaign-web",
        app_version: "1",
        props: { when: "up_front", in_app: "ios_x" },
      })
      await post2({
        event: "campaign_in_app_exit",
        platform: "campaign-web",
        app_version: "1",
        props: { when: "after_override", in_app: "android_other", control: "copy_link" },
      })
      await post2({
        event: "campaign_in_app_exit",
        platform: "campaign-web",
        app_version: "1",
        props: { when: "later", in_app: "ios_other", control: "https://evil.example/x" },
      })
      await post2({
        event: "campaign_in_app_exit",
        platform: "campaign-web",
        app_version: "1",
        props: { when: "up_front", in_app: "android_x", control: "try_anyway" },
      })
      await post2({
        event: "campaign_in_app_exit",
        platform: "campaign-web",
        app_version: "1",
        props: { when: "after_miss", in_app: "android_other", control: "open_link" },
      })
      expect(capture.mock.calls.map((c) => c[0])).toEqual([
        {
          event: "campaign_in_app_shown",
          distinctId: "anonymous",
          properties: {
            when: "up_front",
            in_app: "ios_x",
            platform: "campaign-web",
            app_version: "1",
          },
        },
        {
          event: "campaign_in_app_exit",
          distinctId: "anonymous",
          properties: {
            when: "after_override",
            in_app: "android_other",
            control: "copy_link",
            platform: "campaign-web",
            app_version: "1",
          },
        },
        {
          event: "campaign_in_app_exit",
          distinctId: "anonymous",
          properties: { in_app: "ios_other", platform: "campaign-web", app_version: "1" },
        },
        {
          event: "campaign_in_app_exit",
          distinctId: "anonymous",
          properties: {
            when: "up_front",
            in_app: "android_x",
            control: "try_anyway",
            platform: "campaign-web",
            app_version: "1",
          },
        },
        {
          event: "campaign_in_app_exit",
          distinctId: "anonymous",
          properties: {
            when: "after_miss",
            in_app: "android_other",
            control: "open_link",
            platform: "campaign-web",
            app_version: "1",
          },
        },
      ])

      // A landing view or a reservation reached from the card's link, or a reservation after
      // "Try here anyway", forwards `via` and `in_app`; an unknown `via` is dropped.
      capture.mockClear()
      await post2({
        event: "campaign_landing_view",
        platform: "campaign-web",
        app_version: "1",
        props: { source: "invite", page: "invite", via: "in_app_card", in_app: "ios_x" },
      })
      await post2({
        event: "campaign_reserved",
        platform: "campaign-web",
        app_version: "1",
        props: { fee_waived: true, attempt: "1", via: "in_app_card", in_app: "ios_other" },
      })
      await post2({
        event: "campaign_reserved",
        platform: "campaign-web",
        app_version: "1",
        props: { fee_waived: false, attempt: "2+", via: "try_anyway", in_app: "android_other" },
      })
      await post2({
        event: "campaign_reserved",
        platform: "campaign-web",
        app_version: "1",
        props: { fee_waived: true, attempt: "1", via: "escape", in_app: "android_x" },
      })
      // A marked arrival whose link named no app it knows.
      await post2({
        event: "campaign_landing_view",
        platform: "campaign-web",
        app_version: "1",
        props: { source: "direct", page: "landing", via: "in_app_card" },
      })
      expect(capture.mock.calls.map((c) => c[0])).toEqual([
        {
          event: "campaign_landing_view",
          distinctId: "anonymous",
          properties: {
            source: "invite",
            page: "invite",
            via: "in_app_card",
            in_app: "ios_x",
            platform: "campaign-web",
            app_version: "1",
          },
        },
        {
          event: "campaign_reserved",
          distinctId: "anonymous",
          properties: {
            fee_waived: true,
            attempt: "1",
            via: "in_app_card",
            in_app: "ios_other",
            platform: "campaign-web",
            app_version: "1",
          },
        },
        {
          event: "campaign_reserved",
          distinctId: "anonymous",
          properties: {
            fee_waived: false,
            attempt: "2+",
            via: "try_anyway",
            in_app: "android_other",
            platform: "campaign-web",
            app_version: "1",
          },
        },
        {
          event: "campaign_reserved",
          distinctId: "anonymous",
          properties: {
            fee_waived: true,
            attempt: "1",
            in_app: "android_x",
            platform: "campaign-web",
            app_version: "1",
          },
        },
        {
          event: "campaign_landing_view",
          distinctId: "anonymous",
          properties: {
            source: "direct",
            page: "landing",
            via: "in_app_card",
            platform: "campaign-web",
            app_version: "1",
          },
        },
      ])

      // The laptop help card: shown, tapped and answered forward their closed props; a value
      // outside a set is dropped and the event still forwards.
      capture.mockClear()
      const help = { platform: "campaign-web", app_version: "1" }
      await post2({
        event: "campaign_phone_help_shown",
        ...help,
        props: { sheet_open: "10s_plus", sheet_route: "phone_qr", os: "windows" },
      })
      await post2({
        event: "campaign_phone_help_exit",
        ...help,
        props: {
          sheet_open: "under_10s",
          sheet_route: "security_key",
          os: "macos",
          control: "phone_link",
        },
      })
      await post2({
        event: "campaign_phone_help_exit",
        ...help,
        props: {
          sheet_open: "10s_plus",
          sheet_route: "phone_qr",
          os: "linux",
          control: "try_again",
        },
      })
      await post2({
        event: "campaign_phone_help_answer",
        ...help,
        props: {
          sheet_open: "under_10s",
          sheet_route: "phone_qr",
          os: "windows",
          close_answer: "windows_hello",
        },
      })
      await post2({
        event: "campaign_phone_help_answer",
        ...help,
        props: {
          sheet_open: "5s",
          sheet_route: "phone_qr",
          os: "windows 11",
          close_answer: "my phone died",
          control: "back",
        },
      })
      // A phone's page load reached from the card's link, and its reservation.
      await post2({
        event: "campaign_landing_view",
        ...help,
        props: { source: "invite", page: "invite", via: "phone_link" },
      })
      await post2({
        event: "campaign_reserved",
        ...help,
        props: { fee_waived: true, attempt: "1", via: "phone_link" },
      })
      expect(capture.mock.calls.map((c) => c[0])).toEqual([
        {
          event: "campaign_phone_help_shown",
          distinctId: "anonymous",
          properties: { sheet_open: "10s_plus", sheet_route: "phone_qr", os: "windows", ...help },
        },
        {
          event: "campaign_phone_help_exit",
          distinctId: "anonymous",
          properties: {
            sheet_open: "under_10s",
            sheet_route: "security_key",
            os: "macos",
            control: "phone_link",
            ...help,
          },
        },
        {
          event: "campaign_phone_help_exit",
          distinctId: "anonymous",
          properties: {
            sheet_open: "10s_plus",
            sheet_route: "phone_qr",
            os: "linux",
            control: "try_again",
            ...help,
          },
        },
        {
          event: "campaign_phone_help_answer",
          distinctId: "anonymous",
          properties: {
            sheet_open: "under_10s",
            sheet_route: "phone_qr",
            os: "windows",
            close_answer: "windows_hello",
            ...help,
          },
        },
        {
          event: "campaign_phone_help_answer",
          distinctId: "anonymous",
          properties: { sheet_route: "phone_qr", ...help },
        },
        {
          event: "campaign_landing_view",
          distinctId: "anonymous",
          properties: { source: "invite", page: "invite", via: "phone_link", ...help },
        },
        {
          event: "campaign_reserved",
          distinctId: "anonymous",
          properties: { fee_waived: true, attempt: "1", via: "phone_link", ...help },
        },
      ])

      // The reservation attempt and the wallet hand-off forward their closed props; a value
      // outside a prop's set, or a key no campaign event sends, stays in Postgres.
      capture.mockClear()
      const campaign = { platform: "campaign-web", app_version: "1" }
      await post2({ event: "campaign_reserve_attempted", ...campaign, props: { attempt: "2+" } })
      await post2({
        event: "campaign_reserve_failed",
        ...campaign,
        props: { code: "preflight_cancelled", attempt: "1" },
      })
      await post2({
        event: "campaign_wallet_handoff",
        ...campaign,
        props: {
          trigger: "click",
          account: "new",
          screen: "tag_claimed",
          kind: "earned_tag",
          transport: "sealed",
        },
      })
      await post2({
        event: "campaign_wallet_handoff",
        ...campaign,
        props: {
          trigger: "auto",
          account: "existing",
          screen: "https://wallet.zk.money/claim/alice",
          handle: "alice",
          transport: "plain",
          plain_reason: "seal_pending",
        },
      })
      await post2({
        event: "campaign_wallet_handoff",
        ...campaign,
        props: { transport: "fragment", plain_reason: "cookie blocked for 0f8e1c2a" },
      })
      await post2({
        event: "campaign_tag_switch_clicked",
        ...campaign,
        props: { screen: "granted" },
      })
      expect(capture.mock.calls.map((c) => c[0])).toEqual([
        {
          event: "campaign_reserve_attempted",
          distinctId: "anonymous",
          properties: { attempt: "2+", ...campaign },
        },
        {
          event: "campaign_reserve_failed",
          distinctId: "anonymous",
          properties: { code: "preflight_cancelled", attempt: "1", ...campaign },
        },
        {
          event: "campaign_wallet_handoff",
          distinctId: "anonymous",
          properties: {
            trigger: "click",
            account: "new",
            screen: "tag_claimed",
            kind: "earned_tag",
            transport: "sealed",
            ...campaign,
          },
        },
        {
          event: "campaign_wallet_handoff",
          distinctId: "anonymous",
          properties: {
            trigger: "auto",
            account: "existing",
            transport: "plain",
            plain_reason: "seal_pending",
            ...campaign,
          },
        },
        { event: "campaign_wallet_handoff", distinctId: "anonymous", properties: campaign },
        {
          event: "campaign_tag_switch_clicked",
          distinctId: "anonymous",
          properties: { screen: "granted", ...campaign },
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
        "bytag_local_copy_wrong_key",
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

  describe("passkey_ceremony", () => {
    const sid = "3b9f2c1a-4d5e-4f60-8a7b-9c0d1e2f3a4b"
    const sha = "0123456789abcdef0123456789abcdef01234567"
    const credentialId = "q1r0Jv6bXk3nZ8yLw2tHcA9pE4sUoGfM7dViKjNlB5Q"
    const aaguid = "fbfc3007-154e-4ecc-8c0b-6e020557d7bd"
    // Postgres truncates this instant to its UTC hour; the pg suite covers the SQL itself.
    const clock = "2026-09-16T10:42:17.123Z"
    const fetchFn = vi.fn(async (_url: string, _init: RequestInit) => ({ ok: true, status: 200 }))
    const forwarder = new PosthogForwarder(
      {
        environment: "staging",
        apiKey: "phc_test",
        host: "https://ph.invalid",
        flushIntervalMs: 60_000,
        maxBatch: 100,
        maxQueue: 100,
      },
      fetchFn,
    )
    const capture = vi.spyOn(forwarder, "capture")
    const passkeyApp = express()
    passkeyApp.use(express.json())
    passkeyApp.use(
      "/events",
      createEventsRouter(pool, forwarder, () => new Date(clock)),
    )
    let passkeyServer: Server
    let passkeyUrl: string

    beforeAll(async () => {
      await new Promise<void>((resolve) => {
        passkeyServer = passkeyApp.listen(0, () => resolve())
      })
      passkeyUrl = `http://127.0.0.1:${(passkeyServer.address() as AddressInfo).port}/events`
    })
    afterAll(() => new Promise<void>((resolve) => passkeyServer.close(() => resolve())))
    beforeEach(async () => {
      await forwarder.flush()
      capture.mockClear()
      fetchFn.mockClear()
    })

    const postPasskey = (body: Record<string, unknown>) =>
      fetch(passkeyUrl, {
        method: "POST",
        headers: { "content-type": "application/json", "user-agent": "Mozilla/5.0 (iPhone)" },
        body: JSON.stringify({ event: "passkey_ceremony", ...body }),
      })
    const insertParams = () =>
      query.mock.calls.map((call) => (call as unknown as [string, unknown[]])[1])
    const sentBatch = async () => {
      await forwarder.flush()
      return fetchFn.mock.calls.flatMap(([, init]) => JSON.parse(init.body as string).batch)
    }

    it("stores a campaign result at one UTC hour, with no ids and no inline capture", async () => {
      const props = {
        ceremony: "create",
        outcome: "refused",
        reason: "provider_not_supported",
        provider: "bitwarden",
        credential_created: "yes",
        backup_eligible: "yes",
        route: "phone_qr",
        prompts: "1",
        attempt: "3+",
        elapsed: "10_60s",
        phone_reach: "no_hybrid",
        device_class: "laptop",
        os: "macos",
        os_major: 15,
        os_version: "15.1",
        browser: "chrome",
        browser_major: 140,
      }
      const res = await postPasskey({ platform: "campaign-web", app_version: "1", props })
      expect(res.status).toBe(204)
      const [sql] = query.mock.calls[0] as unknown as [string]
      expect(sql).toContain("created_at")
      expect(sql).toContain(
        "date_trunc('hour', COALESCE($7::timestamptz, now()) AT TIME ZONE 'UTC')",
      )
      const [params] = insertParams()
      expect(params).toEqual([
        "passkey_ceremony",
        null,
        "campaign-web",
        "1",
        null,
        expect.any(String),
        clock,
      ])
      expect(JSON.parse(params[5] as string)).toEqual(props)
      expect(capture).not.toHaveBeenCalled()
      expect(await sentBatch()).toEqual([])
    })

    it("stores a signup result at one UTC hour, keeping its build version and no ids", async () => {
      const props = {
        ceremony: "create",
        outcome: "succeeded",
        provider: "icloud_keychain",
        credential_created: "yes",
        backup_eligible: "yes",
        route: "same_device",
        prompts: "1",
        attempt: "1",
        elapsed: "1_10s",
        phone_reach: "ok",
        device_class: "phone",
        os: "ios",
        os_major: 18,
        os_version: "26.5",
        browser: "safari",
        browser_major: 26,
        // The signup front sends a flow; the projection drops it, as it does for the campaign.
        flow: "onboarding",
      }
      const res = await postPasskey({
        platform: "web-signup",
        app_version: sha,
        session_id: sid,
        props,
      })
      expect(res.status).toBe(204)
      const [sql] = query.mock.calls[0] as unknown as [string]
      expect(sql).toContain(
        "date_trunc('hour', COALESCE($7::timestamptz, now()) AT TIME ZONE 'UTC')",
      )
      const [params] = insertParams()
      expect(params).toEqual([
        "passkey_ceremony",
        null,
        "web-signup",
        sha,
        null,
        expect.any(String),
        clock,
      ])
      const { flow, ...withoutFlow } = props
      expect(JSON.parse(params[5] as string)).toEqual(withoutFlow)
      expect(capture).not.toHaveBeenCalled()
      expect(await sentBatch()).toEqual([])
    })

    it("keeps the wallet session id and the default time, and exports no commit SHA", async () => {
      const props = {
        ceremony: "approve_tx",
        outcome: "succeeded",
        provider: "unknown",
        backup_eligible: "unknown",
        route: "same_device",
        prompts: "1",
        attempt: "2",
        elapsed: "under_1s",
        device_class: "phone",
        os: "android",
        os_major: 16,
        browser: "chrome",
        browser_major: 139,
        flow: "paylink-claim-l1",
      }
      const res = await postPasskey({
        session_id: sid,
        platform: "web",
        app_version: sha,
        props: { viewport: "sm", ...props },
      })
      expect(res.status).toBe(204)
      const [sql] = query.mock.calls[0] as unknown as [string]
      expect(sql).not.toContain("created_at")
      const [params] = insertParams()
      expect(params).toEqual(["passkey_ceremony", sid, "web", sha, null, expect.any(String)])
      expect(JSON.parse(params[5] as string)).toEqual(props)
      expect(capture.mock.calls[0][0]).toStrictEqual({
        event: "passkey_ceremony",
        distinctId: sid,
        properties: { ...props, platform: "web" },
      })
      const batch = await sentBatch()
      expect(batch).toHaveLength(1)
      expect(batch[0]).not.toHaveProperty("timestamp")
      expect(batch[0].distinct_id).toBe(sid)
      expect(JSON.stringify(batch)).not.toContain(sha)
    })

    it.each(["web", "web-signup"])(
      "keeps the wrong-key reason, the OS version and the extension flag on a %s row",
      async (platform) => {
        const props = {
          ceremony: "sign_in",
          outcome: "refused",
          reason: "local_copy_wrong_key",
          route: "same_device",
          extension_present: "no",
          device_class: "laptop",
          os: "macos",
          os_major: 26,
          os_version: "26.2",
        }
        const res = await postPasskey({ session_id: sid, platform, app_version: sha, props })
        expect(res.status).toBe(204)
        expect(JSON.parse(insertParams()[0][5] as string)).toEqual(props)
      },
    )

    it.each([
      ["a patch version", { os_version: "26.2.1" }],
      ["a bare major", { os_version: "26" }],
      ["a numeric version", { os_version: 26.2 }],
      ["a trailing newline", { os_version: "26.2\n" }],
      ["a boolean extension flag", { extension_present: true }],
      ["an unlisted extension flag", { extension_present: "maybe" }],
    ])("drops %s and keeps the row", async (_name, bad) => {
      const res = await postPasskey({
        session_id: sid,
        platform: "web",
        app_version: sha,
        props: { ceremony: "sign_in", outcome: "refused", ...bad },
      })
      expect(res.status).toBe(204)
      expect(JSON.parse(insertParams()[0][5] as string)).toEqual({
        ceremony: "sign_in",
        outcome: "refused",
      })
    })

    interface EnvelopeCase {
      name: string
      body: Record<string, unknown>
      stored: [sessionId: string | null, platform: string | null, appVersion: string | null]
      /** The inline capture's envelope; null when the row is left to the hourly forward. */
      forwarded: { platform?: string; app_version?: string } | null
    }
    it.each<EnvelopeCase>([
      {
        name: "a campaign session id",
        body: { platform: "campaign-web", app_version: "1", session_id: sid },
        stored: [null, "campaign-web", "1"],
        forwarded: null,
      },
      {
        name: "a credential id as the campaign version",
        body: { platform: "campaign-web", app_version: credentialId },
        stored: [null, "campaign-web", null],
        forwarded: null,
      },
      {
        name: "an AAGUID as the campaign version",
        body: { platform: "campaign-web", app_version: aaguid },
        stored: [null, "campaign-web", null],
        forwarded: null,
      },
      {
        name: "a wallet version as the campaign version",
        body: { platform: "campaign-web", app_version: "dev" },
        stored: [null, "campaign-web", null],
        forwarded: null,
      },
      {
        name: "a session id sent with a signup row",
        body: { platform: "web-signup", session_id: sid, app_version: sha },
        stored: [null, "web-signup", sha],
        forwarded: null,
      },
      {
        name: "a signup dev build",
        body: { platform: "web-signup", app_version: "dev" },
        stored: [null, "web-signup", "dev"],
        forwarded: null,
      },
      {
        name: "a malformed signup version",
        body: { platform: "web-signup", app_version: credentialId },
        stored: [null, "web-signup", null],
        forwarded: null,
      },
      {
        name: "a 64-character wallet version",
        body: { platform: "web", session_id: sid, app_version: "x".repeat(64) },
        stored: [sid, "web", null],
        forwarded: { platform: "web" },
      },
      {
        name: "the campaign version from the wallet",
        body: { platform: "web", session_id: sid, app_version: "1" },
        stored: [sid, "web", null],
        forwarded: { platform: "web" },
      },
      {
        name: "a wallet release version",
        body: { platform: "web", session_id: sid, app_version: "1.4.0-rc.2" },
        stored: [sid, "web", "1.4.0-rc.2"],
        forwarded: { platform: "web" },
      },
      {
        name: "a wallet dev build",
        body: { platform: "web", session_id: sid, app_version: "dev" },
        stored: [sid, "web", "dev"],
        forwarded: { platform: "web", app_version: "dev" },
      },
      {
        name: "a wallet session id that is not a UUID",
        body: { platform: "web", session_id: "0x" + "ab".repeat(20), app_version: "dev" },
        stored: [null, "web", "dev"],
        forwarded: { platform: "web", app_version: "dev" },
      },
      {
        name: "the ios platform",
        body: { platform: "ios", session_id: sid, app_version: "dev" },
        stored: [null, null, null],
        forwarded: null,
      },
      {
        name: "the paylink-web platform",
        body: { platform: "paylink-web", session_id: sid, app_version: "1" },
        stored: [null, null, null],
        forwarded: null,
      },
      {
        name: "no platform",
        body: { session_id: sid, app_version: "1" },
        stored: [null, null, null],
        forwarded: null,
      },
      {
        name: "an oversized wallet session id and version",
        body: {
          platform: "web",
          session_id: sid.padEnd(80, "0"),
          app_version: sha.padEnd(80, "0"),
        },
        stored: [null, "web", null],
        forwarded: { platform: "web" },
      },
      {
        name: "an oversized platform",
        body: { platform: "campaign-web".padEnd(40, "x"), app_version: "1" },
        stored: [null, null, null],
        forwarded: null,
      },
      {
        name: "a non-string wallet session id and version",
        body: { platform: "web", session_id: 42, app_version: { sha } },
        stored: [null, "web", null],
        forwarded: { platform: "web" },
      },
      {
        name: "a non-string platform",
        body: { platform: ["campaign-web"], app_version: 1 },
        stored: [null, null, null],
        forwarded: null,
      },
    ])(
      "stores and forwards $name only through the projection",
      async ({ body, stored, forwarded }) => {
        const res = await postPasskey({ ...body, props: { outcome: "succeeded" } })
        expect(res.status).toBe(204)
        const [sessionId, platform, appVersion] = stored
        expect(insertParams()).toEqual([
          [
            "passkey_ceremony",
            sessionId,
            platform,
            appVersion,
            null,
            '{"outcome":"succeeded"}',
            // Only wallet rows keep full time; the rest are stored at their hour.
            ...(platform === "web" ? [] : [clock]),
          ],
        ])
        if (!forwarded) {
          expect(capture).not.toHaveBeenCalled()
          expect(await sentBatch()).toEqual([])
          return
        }
        expect(capture.mock.calls[0][0]).toStrictEqual({
          event: "passkey_ceremony",
          distinctId: sessionId ?? "anonymous",
          properties: { outcome: "succeeded", ...forwarded },
        })
        const [sent] = await sentBatch()
        expect(sent.distinct_id).toBe(sessionId ?? "anonymous")
        expect(sent).not.toHaveProperty("timestamp")
        expect(sent).not.toHaveProperty("uuid")
        expect(sent.properties.platform).toBe(forwarded.platform)
        expect(sent.properties.app_version).toBe(forwarded.app_version)
      },
    )

    it("keeps flow only on wallet rows", async () => {
      const props = { ceremony: "sign_in", outcome: "succeeded", flow: "enter" }
      for (const envelope of [
        { platform: "web", session_id: sid, app_version: "dev" },
        { platform: "campaign-web", app_version: "1" },
        { platform: "ios" },
        {},
      ]) {
        expect((await postPasskey({ ...envelope, props })).status).toBe(204)
      }
      const { flow: _flow, ...withoutFlow } = props
      expect(insertParams().map((params) => JSON.parse(params[5] as string))).toEqual([
        props,
        withoutFlow,
        withoutFlow,
        withoutFlow,
      ])
      expect(capture.mock.calls.map(([event]) => event.properties)).toEqual([
        { ...props, platform: "web", app_version: "dev" },
      ])
    })

    it("stores and forwards only vocabulary props", async () => {
      const kept = { ceremony: "sign_in", outcome: "failed", reason: "after_prompt" }
      for (const major of [15.5, "15", 1000, 0]) {
        const res = await postPasskey({
          platform: "web",
          session_id: sid,
          app_version: "dev",
          props: {
            ...kept,
            duration_ms: 1200,
            code: "tag_taken",
            aaguid,
            credentialId,
            provider: "lastpass",
            route: { same_device: true },
            phone_reach: "below_floor",
            constructor: "create",
            os_major: major,
            browser_major: major,
          },
        })
        expect(res.status).toBe(204)
      }
      expect(insertParams().map((params) => JSON.parse(params[5] as string))).toEqual(
        Array(4).fill(kept),
      )
      expect(capture.mock.calls.map(([event]) => event.properties)).toEqual(
        Array(4).fill({ ...kept, platform: "web", app_version: "dev" }),
      )
      const batch = JSON.stringify(await sentBatch())
      for (const dropped of [aaguid, credentialId, "lastpass", "tag_taken", "duration_ms"]) {
        expect(batch).not.toContain(dropped)
      }
    })

    it("rejects a body whose props are not an object", async () => {
      const res = await postPasskey({ platform: "campaign-web", props: "create" })
      expect(res.status).toBe(400)
      expect(query).not.toHaveBeenCalled()
      expect(capture).not.toHaveBeenCalled()
    })

    it("stores other events raw and forwards them through the shared prop schema", async () => {
      const res = await postPasskey({
        event: "campaign_reserve_started",
        session_id: sid,
        platform: "campaign-web",
        app_version: "1",
        props: { duration_ms: 12.4, aaguid },
      })
      expect(res.status).toBe(204)
      const [sql] = query.mock.calls[0] as unknown as [string]
      expect(sql).not.toContain("created_at")
      expect(insertParams()).toEqual([
        [
          "campaign_reserve_started",
          sid,
          "campaign-web",
          "1",
          "Mozilla/5.0 (iPhone)",
          JSON.stringify({ duration_ms: 12.4, aaguid }),
        ],
      ])
      expect(capture.mock.calls[0][0]).toStrictEqual({
        event: "campaign_reserve_started",
        distinctId: sid,
        properties: { duration_ms: 12, platform: "campaign-web", app_version: "1" },
      })
    })

    describe("hand-off diagnostics", () => {
      const postHandoff = (body: Record<string, unknown>) =>
        fetch(passkeyUrl, {
          method: "POST",
          headers: { "content-type": "application/json", "user-agent": "Mozilla/5.0 (iPhone)" },
          body: JSON.stringify(body),
        })
      const received = { receipt: "rejected", rejection: "no_key" }
      const adopted = { key_source: "handoff", material: "accepted" }

      // Whatever the envelope claims, the name alone picks the anonymous projection.
      it.each([
        ["no platform", {}],
        ["an empty platform object", { platform: {} }],
        ["the wallet platform", { platform: "web" }],
        ["the campaign platform", { platform: "campaign-web" }],
        ["an unknown platform", { platform: "x" }],
        ["a wallet session id", { platform: "web", session_id: sid }],
        ["a malformed session id", { platform: "web-signup", session_id: "0xabc" }],
        ["a non-string session id", { session_id: 7, app_version: 3 }],
      ])("stores %s at the hour with no ids and no inline capture", async (_, envelope) => {
        for (const [event, props] of [
          ["handoff_received", received],
          ["handoff_adopted", adopted],
        ] as const) {
          query.mockClear()
          const res = await postHandoff({ event, app_version: sha, ...envelope, props })
          expect(res.status).toBe(204)
          const [sql, params] = query.mock.calls[0] as unknown as [string, unknown[]]
          expect(sql).toContain(
            "date_trunc('hour', COALESCE($7::timestamptz, now()) AT TIME ZONE 'UTC')",
          )
          const platform = (envelope as { platform?: unknown }).platform
          const kept = platform === "web-signup"
          expect(params).toEqual([
            event,
            null,
            kept ? "web-signup" : null,
            kept ? sha : null,
            null,
            JSON.stringify(props),
            clock,
          ])
        }
        expect(capture).not.toHaveBeenCalled()
        expect(await sentBatch()).toEqual([])
      })

      it("keeps the signup platform and its build version, and only vocabulary props", async () => {
        const res = await postHandoff({
          event: "handoff_received",
          platform: "web-signup",
          app_version: sha,
          session_id: sid,
          props: {
            ...received,
            rejection_detail: "cookie missing for 0f8e1c2a",
            fragment: "h=0f8e1c2a.abc",
            handle: "alice",
          },
        })
        expect(res.status).toBe(204)
        expect(insertParams()[0]).toEqual([
          "handoff_received",
          null,
          "web-signup",
          sha,
          null,
          JSON.stringify(received),
          clock,
        ])
        expect(capture).not.toHaveBeenCalled()
      })

      it("drops values outside the vocabulary", async () => {
        await postHandoff({
          event: "handoff_adopted",
          platform: "web-signup",
          props: { key_source: "keychain", material: true },
        })
        expect(JSON.parse(insertParams()[0][5] as string)).toEqual({})
      })

      it("rejects a body whose props are not an object", async () => {
        const res = await postHandoff({ event: "handoff_received", props: "accepted" })
        expect(res.status).toBe(400)
        expect(query).not.toHaveBeenCalled()
      })

      describe("passkey_divergence", () => {
        const divergence = {
          reason: "local_copy_wrong_key",
          ceremony: "unlock",
          os: "macos",
          os_version: "26.2",
          browser: "chrome",
          extension_present: "no",
        }
        const body = {
          event: "passkey_divergence",
          session_id: null,
          platform: "web-signup",
          props: divergence,
        }

        it("is stored at the hour with its props, no ids and no user agent", async () => {
          const res = await postHandoff({ ...body, app_version: sha })
          expect(res.status).toBe(204)
          expect(insertParams()[0]).toEqual([
            "passkey_divergence",
            null,
            "web-signup",
            sha,
            null,
            JSON.stringify(divergence),
            clock,
          ])
          expect(capture).not.toHaveBeenCalled()
          expect(await sentBatch()).toEqual([])
        })

        it("keeps only its own props, whatever the envelope and the body claim", async () => {
          await postHandoff({
            event: "passkey_divergence",
            session_id: sid,
            platform: "web",
            props: {
              ...divergence,
              reason: "passkey_mismatch",
              os_version: "26.2.1",
              route: "same_device",
              provider: "icloud_keychain",
              browser_major: 140,
              detail: "free text",
            },
          })
          const params = insertParams()[0]
          expect(params.slice(0, 5)).toEqual(["passkey_divergence", null, null, null, null])
          expect(JSON.parse(params[5] as string)).toEqual({
            ceremony: "unlock",
            os: "macos",
            browser: "chrome",
            extension_present: "no",
          })
        })

        it("keeps the likely reason too", async () => {
          const props = { ...divergence, reason: "no_wallet_for_passkey", ceremony: "sign_in" }
          await postHandoff({ ...body, props })
          expect(JSON.parse(insertParams()[0][5] as string)).toEqual(props)
        })

        // The general path is where an API without this event takes the body: it must store nothing.
        it("is a body the general path refuses, because of its null session id", async () => {
          expect(EventSchema.safeParse(body).success).toBe(false)
          expect(EventSchema.safeParse({ ...body, session_id: undefined }).success).toBe(true)
          const res = await postHandoff({ ...body, event: "unlisted_event" })
          expect(res.status).toBe(400)
          expect(query).not.toHaveBeenCalled()
        })
      })
    })
  })

  // Last: the limiter counts every request this file has sent from 127.0.0.1.
  it("rate limits past the per-IP threshold", async () => {
    let last = 0
    for (let i = 0; i < 305; i++) {
      last = (await post({ event: "rate_probe" })).status
    }
    expect(last).toBe(429)
  })
})
