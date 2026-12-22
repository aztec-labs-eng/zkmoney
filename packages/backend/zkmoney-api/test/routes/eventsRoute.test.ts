import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { AddressInfo } from "node:net"
import type { Server } from "node:http"
import express from "express"

import {
  FORWARDED_EVENTS,
  FORWARDED_PROPS,
  PASSKEY_CEREMONY_ENUM_PROPS,
  STORED_ONLY_PROPS,
  WALLET_USAGE_EVENTS,
  createEventsRouter,
  sanitizeForwardedProps,
} from "../../src/routes/events.js"
import type { Pool } from "../../src/db/pool.js"
import { PosthogForwarder, type FetchLike, type PosthogEvent } from "../../src/posthog/forwarder.js"
import { omit } from "../support/omit.js"

// Route-level coverage without a live Postgres: a stub pool captures the INSERT.
const query = vi.fn(async () => ({ rows: [] }))
const pool = { query } as unknown as Pool

const app = express()
// Mirrors app.ts: text/plain parses as JSON for the marketing-web page pings.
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
      event: "send_submitted",
      session_id: "s1",
      platform: "web",
      props: { a: 1 },
    })
    expect(res.status).toBe(204)
    expect(query).toHaveBeenCalledOnce()
    const [sql, params] = query.mock.calls[0] as unknown as [string, unknown[]]
    expect(sql).toContain("INSERT INTO events")
    expect(params).toEqual(["send_submitted", "s1", "web", null, "test-agent/1.0", '{"a":1}'])
  })

  it("rejects an invalid body with 400 and no insert", async () => {
    const res = await post({})
    expect(res.status).toBe(400)
    expect(query).not.toHaveBeenCalled()
  })

  it("accepts the text/plain body a marketing page ping arrives as", async () => {
    const res = await fetch(`${baseUrl}/events`, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({
        event: "marketing_landing_view",
        platform: "marketing-web",
        props: { source: "direct" },
      }),
    })
    expect(res.status).toBe(204)
    const [, params] = query.mock.calls[0] as unknown as [string, unknown[]]
    expect(params[0]).toBe("marketing_landing_view")
    expect(params[1]).toBeNull() // no session id, by design
  })

  it("maps an insert failure to a generic 500 without leaking detail", async () => {
    query.mockRejectedValueOnce(new Error("connect ECONNREFUSED postgres:5432 password=hunter2"))
    const res = await post({ event: "e" })
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: "internal error" })
  })

  it("stamps each PostHog copy with the time the API received it", async () => {
    const capture = vi.fn()
    let clock = Date.parse("2026-11-06T01:07:28.000Z")
    const stampApp = express()
    stampApp.use(express.json())
    stampApp.use(
      "/events",
      createEventsRouter(
        pool,
        { capture } as unknown as PosthogForwarder,
        () => new Date((clock += 300)),
      ),
    )
    const stampServer = await new Promise<Server>((resolve) => {
      const s = stampApp.listen(0, () => resolve(s))
    })
    try {
      const url = `http://127.0.0.1:${(stampServer.address() as AddressInfo).port}/events`
      for (const action of ["shown", "upgrade"]) {
        const res = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            event: "migration_prompted",
            platform: "web",
            props: { action, legs: 1 },
          }),
        })
        expect(res.status).toBe(204)
      }
      expect(capture.mock.calls.map((c) => [c[0].properties.action, c[0].timestamp])).toEqual([
        ["shown", "2026-11-06T01:07:28.300Z"],
        ["upgrade", "2026-11-06T01:07:28.600Z"],
      ])
    } finally {
      await new Promise<void>((resolve) => stampServer.close(() => resolve()))
    }
  })

  it("forwards to PostHog after the insert, keyed by the client analytics id", async () => {
    const capture = vi.fn()
    const app2 = express()
    app2.use(express.json())
    app2.use(
      "/events",
      createEventsRouter(pool, {
        capture: (e: PosthogEvent) => capture(omit(e, "timestamp")),
      } as unknown as PosthogForwarder),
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
          deposit_intent: false,
          code: "tag_taken",
          unknown_key: "anything", // key not in the schema
          email_locked: false, // an older build's key, no longer in the schema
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
          deposit_intent: false,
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
      // A 0x address is not a UUID; "marketing-web/1"-style versions and free-text platforms drop.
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

      // The vocabulary the wallet emits today forwards intact.
      capture.mockClear()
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
      const device = { cross_origin_isolated: true, hardware_concurrency: 8 }
      await post2({
        event: "pxe_boot_completed",
        session_id: sid,
        props: { duration_ms: 812, attempts: 1, ...device },
      })
      await post2({
        event: "tx_timing",
        session_id: sid,
        props: { flow: "paylink-claim", status: "ok", proving_ms: 41_000, ...device },
      })
      expect(capture.mock.calls.map((c) => c[0].properties)).toEqual([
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
        { duration_ms: 812, attempts: 1, ...device },
        { flow: "paylink-claim", status: "ok", proving_ms: 41_000, ...device },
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

      // marketing-web's pings: identifier-free, closed props; an off-list cta drops alone.
      capture.mockClear()
      await post2({
        event: "marketing_landing_view",
        platform: "marketing-web",
        app_version: "1",
        props: { source: "search" },
      })
      await post2({
        event: "marketing_cta_clicked",
        platform: "marketing-web",
        app_version: "1",
        props: { cta: "hero_wallet" },
      })
      await post2({
        event: "marketing_cta_clicked",
        platform: "marketing-web",
        app_version: "1",
        props: { cta: "https://evil.example" },
      })
      await post2({ event: "marketing_film_opened", platform: "marketing-web", app_version: "1" })
      await post2({
        event: "marketing_section_viewed",
        platform: "marketing-web",
        app_version: "1",
        props: { section: "faq" },
      })
      // The API adds the device and browser buckets; Node's fetch reads as neither.
      const envelope = {
        platform: "marketing-web",
        app_version: "1",
        device_class: "other",
        browser_family: "other",
      }
      expect(capture.mock.calls.map((c) => c[0])).toEqual([
        {
          event: "marketing_landing_view",
          distinctId: "anonymous",
          properties: { source: "search", ...envelope },
        },
        {
          event: "marketing_cta_clicked",
          distinctId: "anonymous",
          properties: { cta: "hero_wallet", ...envelope },
        },
        { event: "marketing_cta_clicked", distinctId: "anonymous", properties: envelope },
        { event: "marketing_film_opened", distinctId: "anonymous", properties: envelope },
        {
          event: "marketing_section_viewed",
          distinctId: "anonymous",
          properties: { section: "faq", ...envelope },
        },
      ])

      // The waitlist pages: page, campaign and referrer are closed values, and a raw utm tag, an
      // email or free text drops.
      capture.mockClear()
      await post2({
        event: "marketing_landing_view",
        platform: "marketing-web",
        app_version: "1",
        props: { page: "card", source: "x-post", campaign: "card", referrer: "google" },
      })
      await post2({
        event: "marketing_waitlist_joined",
        platform: "marketing-web",
        app_version: "1",
        props: {
          list: "general",
          interest_app: true,
          interest_card: true,
          source: "email",
          campaign: "spring-launch-2027",
          email: "ada@example.com",
          utm_campaign: "spring-launch-2027",
          suggestion: "secret free text",
        },
      })
      expect(capture.mock.calls.map((c) => c[0])).toEqual([
        {
          event: "marketing_landing_view",
          distinctId: "anonymous",
          properties: {
            page: "card",
            source: "x-post",
            campaign: "card",
            referrer: "google",
            ...envelope,
          },
        },
        {
          event: "marketing_waitlist_joined",
          distinctId: "anonymous",
          properties: {
            list: "general",
            interest_app: true,
            interest_card: true,
            source: "email",
            ...envelope,
          },
        },
      ])

      // A join from the wallet's Investments screen keeps its own source and campaign.
      capture.mockClear()
      await post2({
        event: "marketing_waitlist_joined",
        platform: "marketing-web",
        app_version: "1",
        props: { list: "general", interest_beta: true, source: "wallet", campaign: "investments" },
      })
      expect(capture.mock.calls.map((c) => c[0])).toEqual([
        {
          event: "marketing_waitlist_joined",
          distinctId: "anonymous",
          properties: {
            list: "general",
            interest_beta: true,
            source: "wallet",
            campaign: "investments",
            ...envelope,
          },
        },
      ])

      // The page's tag picker: the check's result, never the tag.
      capture.mockClear()
      await post2({
        event: "marketing_tag_checked",
        platform: "marketing-web",
        app_version: "1",
        props: { tag_result: "taken", tag: "maya" },
      })
      await post2({
        event: "marketing_tag_suggestion_tapped",
        platform: "marketing-web",
        app_version: "1",
        props: { position: "2", tag: "maya-1" },
      })
      await post2({
        event: "marketing_tag_claim_clicked",
        platform: "marketing-web",
        app_version: "1",
        props: { tag_result: "available" },
      })
      expect(capture.mock.calls.map((c) => [c[0].event, c[0].properties])).toEqual([
        ["marketing_tag_checked", { tag_result: "taken", ...envelope }],
        ["marketing_tag_suggestion_tapped", { position: "2", ...envelope }],
        ["marketing_tag_claim_clicked", { tag_result: "available", ...envelope }],
      ])

      // The buckets come from the User-Agent header: a page's own device_class never wins, and
      // other platforms get none.
      capture.mockClear()
      query.mockClear()
      const safari =
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1"
      for (const platform of ["marketing-web", "docs-web"]) {
        await fetch(`http://127.0.0.1:${port}/events`, {
          method: "POST",
          headers: { "content-type": "application/json", "user-agent": safari },
          body: JSON.stringify({
            event: platform === "docs-web" ? "docs_page_viewed" : "marketing_landing_view",
            platform,
            app_version: "1",
            props: { device_class: "windows", browser_family: "edge" },
          }),
        })
      }
      expect(capture.mock.calls.map((c) => c[0].properties)).toEqual([
        {
          platform: "marketing-web",
          app_version: "1",
          device_class: "ios",
          browser_family: "safari",
        },
        { platform: "docs-web", app_version: "1" },
      ])
      for (const call of query.mock.calls as unknown as [string, unknown[]][]) {
        expect(JSON.stringify(call[1])).not.toContain("windows")
      }

      // Through the wallet's /svc proxy the request's own User-Agent is the proxy's: the viewer's
      // arrives in x-viewer-user-agent and wins, and it is never stored.
      capture.mockClear()
      query.mockClear()
      await fetch(`http://127.0.0.1:${port}/events`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "user-agent": "node",
          "x-viewer-user-agent": safari,
        },
        body: JSON.stringify({
          event: "marketing_landing_view",
          platform: "marketing-web",
          app_version: "1",
        }),
      })
      expect(capture.mock.calls[0][0].properties).toMatchObject({
        device_class: "ios",
        browser_family: "safari",
      })
      expect(JSON.stringify(query.mock.calls)).not.toContain("iPhone")

      // The docs site's pings: identifier-free, closed props. A search's words and a page off the
      // list stay in Postgres.
      capture.mockClear()
      query.mockClear()
      const docs = { platform: "docs-web", app_version: "1" }
      await post2({
        event: "docs_page_viewed",
        ...docs,
        props: { doc: "limits", from_doc: "search", from_search: true },
      })
      await post2({ event: "docs_page_viewed", ...docs, props: { doc: "/docs/0xabc" } })
      await post2({ event: "docs_page_depth", ...docs, props: { doc: "limits", depth: "75" } })
      await post2({
        event: "docs_searched",
        ...docs,
        props: { doc: "limits", found: false, query: "seed phrase" },
      })
      expect(capture.mock.calls.map((c) => c[0])).toEqual([
        {
          event: "docs_page_viewed",
          distinctId: "anonymous",
          properties: { doc: "limits", from_doc: "search", from_search: true, ...docs },
        },
        { event: "docs_page_viewed", distinctId: "anonymous", properties: docs },
        {
          event: "docs_page_depth",
          distinctId: "anonymous",
          properties: { doc: "limits", depth: "75", ...docs },
        },
        {
          event: "docs_searched",
          distinctId: "anonymous",
          properties: { doc: "limits", found: false, ...docs },
        },
      ])
      // The search's words are stored, without the user agent the other rows keep.
      const [depthRow, searchRow] = query.mock.calls.slice(2) as unknown as [string, unknown[]][]
      expect(depthRow![1][4]).toEqual(expect.any(String))
      expect(searchRow![1].slice(4)).toEqual([
        null,
        '{"doc":"limits","found":false,"query":"seed phrase"}',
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
      await post2({
        event: "campaign_in_app_exit",
        platform: "campaign-web",
        app_version: "1",
        props: { when: "up_front", in_app: "android_other", control: "update_link" },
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
        {
          event: "campaign_in_app_exit",
          distinctId: "anonymous",
          properties: {
            when: "up_front",
            in_app: "android_other",
            control: "update_link",
            platform: "campaign-web",
            app_version: "1",
          },
        },
      ])

      // A landing view or a reservation reached from the card's link, or a reservation an old page
      // marked try_anyway, forwards `via` and `in_app`; an unknown `via` is dropped.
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
          control: "dismiss",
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

      // ULT-777 vocabulary forwards intact: the registration terms and an admission failure.
      capture.mockClear()
      await post2({
        event: "registration_terms_accepted",
        session_id: sid,
        props: { fee_waived: true, deposit_intent: false },
      })
      await post2({
        event: "action_failed",
        session_id: sid,
        props: { action: "admission_check", code: "admission_unreachable" },
      })
      expect(capture.mock.calls.map((c) => c[0].properties)).toEqual([
        { fee_waived: true, deposit_intent: false },
        { action: "admission_check", code: "admission_unreachable" },
      ])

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
        "backup_envelope_failed",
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

      capture.mockClear()
      await post2({
        event: "pxe_boot_failed",
        session_id: sid,
        props: { code: "corrupt", attempts: 1 },
      })
      expect(capture.mock.calls.map((c) => c[0].properties)).toEqual([
        { code: "corrupt", attempts: 1 },
      ])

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

  it("forwards every direction and vault a landed Savings move sends", () => {
    expect(WALLET_USAGE_EVENTS.has("savings_move_completed")).toBe(true)
    for (const direction of ["in", "out"])
      for (const vault of ["sky", "steakhouse-usdc"])
        expect(sanitizeForwardedProps({ direction, vault })).toEqual({ direction, vault })
  })

  describe("backup passkey events", () => {
    const sid = "3b9f2c1a-4d5e-4f60-8a7b-9c0d1e2f3a4b"
    const aaguid = "11111111-2222-3333-4444-555555555555"
    const capture = vi.fn()
    const backupApp = express()
    backupApp.use(express.json())
    backupApp.use(
      "/events",
      createEventsRouter(pool, {
        capture: (e: PosthogEvent) => capture(omit(e, "timestamp")),
      } as unknown as PosthogForwarder),
    )
    let backupServer: Server
    let backupUrl: string

    beforeAll(async () => {
      await new Promise<void>((resolve) => {
        backupServer = backupApp.listen(0, () => resolve())
      })
      backupUrl = `http://127.0.0.1:${(backupServer.address() as AddressInfo).port}/events`
    })
    afterAll(() => new Promise<void>((resolve) => backupServer.close(() => resolve())))
    beforeEach(() => capture.mockClear())

    const postBackup = (body: Record<string, unknown>) =>
      fetch(backupUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      })

    it("stores every prop, the id included, and forwards every prop but the id", async () => {
      const props = {
        outcome: "refused",
        provider: "other",
        device_bound: true,
        prf_at_create: false,
        reason: "provider",
        aaguid,
      }
      for (const event of ["backup_passkey_add", "backup_passkey_sign_in"]) {
        query.mockClear()
        capture.mockClear()
        const res = await postBackup({
          event,
          session_id: sid,
          platform: "web",
          app_version: "dev",
          props,
        })
        expect(res.status).toBe(204)
        const [, params] = query.mock.calls[0] as unknown as [string, unknown[]]
        expect(params[0]).toBe(event)
        expect(JSON.parse(String(params[5]))).toEqual(props)
        const forwarded = omit(props, "aaguid")
        expect(capture).toHaveBeenCalledWith({
          event,
          distinctId: sid,
          properties: { ...forwarded, platform: "web", app_version: "dev" },
        })
      }
    })

    it("forwards every outcome, provider, refusal reason and Windows release a backup event sends", async () => {
      const outcomes = ["succeeded", "cancelled", "refused", "failed"]
      const providers = [...PASSKEY_CEREMONY_ENUM_PROPS.get("provider")!]
      const reasons = [
        "provider",
        "no-prf",
        "key-no-prf",
        "unverified",
        "other-credential",
        "same-manager",
      ]
      const sent = [
        ...outcomes.map((outcome) => ({ outcome })),
        ...providers.map((provider) => ({ provider })),
        ...reasons.map((reason) => ({ reason })),
        ...["10", "11"].map((windows_release) => ({ windows_release })),
      ]
      for (const props of sent) {
        capture.mockClear()
        await postBackup({ event: "backup_passkey_add", session_id: sid, props })
        expect(capture.mock.calls[0]![0].properties).toEqual(props)
      }
    })

    it("never forwards a Windows version finer than its release", async () => {
      for (const windows_release of ["15.0.0", "10.0.26100", "12"]) {
        capture.mockClear()
        const props = { outcome: "refused", windows_release }
        await postBackup({ event: "backup_passkey_add", session_id: sid, props })
        expect(capture.mock.calls[0]![0].properties).toEqual({ outcome: "refused" })
      }
    })

    it("forwards every prop and value the backup funnel sends", () => {
      const reached = [
        "signed",
        "published",
        "funded",
        "swept",
        "installed",
        "rerooted",
        "moved",
        "done",
        "conflict",
        "recovered",
        "attention",
      ]
      const phase = ["created", ...reached, "none"]
      const places = ["phone", "phone-or-key", "key", "1password", "proton", "computer"]
      const approvals = ["1", "2-3", "4+"]
      const block = [
        "first_passkey",
        "registered",
        "route",
        "savings",
        "withdrawal",
        "link",
        "upgrade",
        "migration",
        "balance",
        "pieces",
        "synced",
        "uses",
      ]
      const sent: Record<string, Record<string, unknown[]>> = {
        backup_sheet_opened: {
          from: ["home_card", "settings_card", "settings_row", "activity"],
          screen: [
            "keys",
            "blocked",
            "low_balance",
            "unavailable",
            "first_passkey",
            "approve",
            "adding",
            "finish",
            "done",
            "recovery",
            "failed",
            "unreadable",
          ],
        },
        backup_add_tapped: {},
        backup_add_checked: {
          entry: ["ready", "blocked", "low_balance", "unavailable", "first_passkey", "unreadable"],
          block,
          blocks: ["1", "2", "3+"],
          links: ["0", "1", "2+"],
        },
        backup_intro_answered: {
          action: ["continue", "back"],
          picker: [true, false],
          eta: ["<5m", "<15m", "<30m", ">=30m"],
        },
        backup_place_chosen: {
          choice: places,
          default: places,
          options: [4],
          windows10_warning: [true, false],
        },
        backup_pay_submitted: {
          speed: ["standard", "faster"],
          faster: ["offered", "blocked", "none"],
          amount_bucket: ["<5", "<10", "<50", "<100", "<500", "<1k", ">=1k"],
          approvals,
        },
        backup_rotation_phase: {
          phase: reached,
          attention: ["stranded", "route", "corrupt", "move"],
          since_start_ms: [184_000],
          prev_phase_ms: [12_000],
        },
        backup_step_failed: {
          step: ["add", "approve", "fund", "move", "cancel", "recover", "finish"],
          kind: [
            "declined",
            "refused",
            "credential-too-long",
            "changed",
            "first-passkey",
            "route-not-live",
            "route",
            "corrupt",
            "funding-open",
            "not-cancellable",
            "deposit-read",
            "unknown",
          ],
          charged: ["nothing", "funding"],
          leftover: [true, false],
          phase,
        },
        backup_cancelled: {
          phase,
          from: ["cancel", "failure_sheet", "check_passkeys"],
          charged: ["nothing", "funding"],
        },
        backup_failure_answered: {
          sheet: ["closed", "refused", "changed", "failed", "fees", "damaged", "mismatch"],
          control: ["retry", "phone", "back", "cancel", "keys", "check", "report", "close"],
        },
        backup_leave_prompted: { kind: ["leave", "cancel"], answer: ["stay", "confirm"], phase },
        backup_block_action: {
          block,
          action: ["deposit", "activity", "savings", "migration", "sign_out"],
        },
        backup_delayed: { delay: ["route", "uses", "late"], phase },
        backup_recovery: { state: ["held", "sent", "recovered", "empty"], extra: [true, false] },
        account_history_checked: {
          result: ["empty", "found", "unclaimed", "incomplete"],
          holdings: ["main", "savings", "both"],
        },
        account_history_move_ended: {
          outcome: ["moved", "partial", "declined", "refused", "stuck", "failed"],
          approvals,
        },
        backup_passkey_add: { choice: [...places, "none"], attempt: ["1", "2+"] },
        backup_passkey_sign_in: { route: ["enter", "unlock"] },
      }
      for (const [event, props] of Object.entries(sent)) {
        expect(WALLET_USAGE_EVENTS.has(event), event).toBe(true)
        expect(FORWARDED_EVENTS.has(event), event).toBe(true)
        for (const [key, values] of Object.entries(props)) {
          for (const value of values) {
            expect(sanitizeForwardedProps({ [key]: value }), `${event}.${key}=${value}`).toEqual({
              [key]: value,
            })
          }
        }
      }
    })

    it("names stored-only props that no export rule could forward", () => {
      expect([...STORED_ONLY_PROPS.keys()].sort()).toEqual([
        "backup_passkey_add",
        "backup_passkey_sign_in",
      ])
      for (const [event, keys] of STORED_ONLY_PROPS) {
        expect(WALLET_USAGE_EVENTS.has(event), event).toBe(true)
        for (const key of keys) expect(FORWARDED_PROPS, `${event}.${key}`).not.toHaveProperty(key)
      }
    })
  })

  describe("passkey_ceremony", () => {
    const sid = "3b9f2c1a-4d5e-4f60-8a7b-9c0d1e2f3a4b"
    const sha = "0123456789abcdef0123456789abcdef01234567"
    const credentialId = "q1r0Jv6bXk3nZ8yLw2tHcA9pE4sUoGfM7dViKjNlB5Q"
    const aaguid = "fbfc3007-154e-4ecc-8c0b-6e020557d7bd"
    // Postgres truncates this instant to its UTC hour; the pg suite covers the SQL itself.
    const clock = "2026-09-16T10:42:17.123Z"
    const fetchFn = vi.fn<FetchLike>(async () => ({ ok: true, status: 200 }))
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
        made_on: "windows_qr",
        device_class: "laptop",
        os: "macos",
        os_major: 15,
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
        platform_authenticator: "yes",
        device_class: "phone",
        os: "ios",
        os_major: 18,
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
      const withoutFlow = omit(props, "flow")
      expect(JSON.parse(params[5] as string)).toEqual(withoutFlow)
      expect(capture).not.toHaveBeenCalled()
      expect(await sentBatch()).toEqual([])
    })

    it("keeps the wallet session id and the receive time, and exports no commit SHA", async () => {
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
        timestamp: clock,
        properties: { ...props, platform: "web" },
      })
      const batch = await sentBatch()
      expect(batch).toHaveLength(1)
      expect(batch[0].timestamp).toBe(clock)
      expect(batch[0].distinct_id).toBe(sid)
      expect(JSON.stringify(batch)).not.toContain(sha)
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
        name: "a malformed signup version",
        body: { platform: "web-signup", app_version: credentialId },
        stored: [null, "web-signup", null],
        forwarded: null,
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
        forwarded: { platform: "web", app_version: "1.4.0-rc.2" },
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
        name: "the marketing-web platform",
        body: { platform: "marketing-web", session_id: sid, app_version: "1" },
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
          timestamp: clock,
          properties: { outcome: "succeeded", ...forwarded },
        })
        const [sent] = await sentBatch()
        expect(sent.distinct_id).toBe(sessionId ?? "anonymous")
        expect(sent.timestamp).toBe(clock)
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
      const withoutFlow = omit(props, "flow")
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
      const kept = {
        ceremony: "sign_in",
        outcome: "failed",
        reason: "after_prompt",
        error_name: "NotReadableError",
      }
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
            made_on: "mars",
            platform_authenticator: true,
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
      for (const dropped of [
        aaguid,
        credentialId,
        "lastpass",
        "tag_taken",
        "duration_ms",
        "mars",
      ]) {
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
        timestamp: clock,
        properties: { duration_ms: 12, platform: "campaign-web", app_version: "1" },
      })
    })

    describe("onboarding events", () => {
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
        ["the campaign platform", { platform: "campaign-web" }],
        ["a wallet session id", { platform: "web", session_id: sid }],
        ["a non-string session id", { session_id: 7, app_version: 3 }],
        ["the iOS app", { platform: "ios", session_id: sid }],
        ["the Android app", { platform: "android" }],
        ["a platform outside the set", { platform: "iOS" }],
      ])("stores %s at the hour with no ids and no inline capture", async (_, envelope) => {
        for (const [event, props, stored] of [
          ["handoff_received", received, received],
          ["handoff_adopted", adopted, adopted],
          // The daily wallet ping keeps nothing but its name and envelope.
          ["wallet_opened", { has_account: true, viewport: "sm" }, {}],
          // The phone hand-off keeps the computer's OS and the control, never the link it showed.
          ["onboarding_phone_handoff_shown", { os: "linux" }, { os: "linux" }],
          [
            "onboarding_phone_handoff_exit",
            { os: "windows", control: "copy_link", url: "https://zk.money/link#secret" },
            { os: "windows", control: "copy_link" },
          ],
        ] as const) {
          query.mockClear()
          const res = await postHandoff({ event, app_version: sha, ...envelope, props })
          expect(res.status).toBe(204)
          const [sql, params] = query.mock.calls[0] as unknown as [string, unknown[]]
          expect(sql).toContain(
            "date_trunc('hour', COALESCE($7::timestamptz, now()) AT TIME ZONE 'UTC')",
          )
          const platform = (envelope as { platform?: unknown }).platform
          const kept = ["web-signup", "ios", "android"].includes(platform as string)
          expect(params).toEqual([
            event,
            null,
            kept ? platform : null,
            kept ? sha : null,
            null,
            JSON.stringify(stored),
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

      it("keeps the mobile app's platform and its semver build version on the daily wallet ping", async () => {
        for (const [platform, app_version, stored] of [
          ["ios", "0.0.1", ["ios", "0.0.1"]],
          ["ios", "0.0.1+202611271002", ["ios", "0.0.1+202611271002"]],
          ["android", "0.0.1+29409840", ["android", "0.0.1+29409840"]],
          ["android", "1.2.3-beta.4", ["android", "1.2.3-beta.4"]],
          ["ios", "v0.0.1", ["ios", null]],
          ["android", "0.0.1+abc", ["android", null]],
          ["ios", "0.0.1+", ["ios", null]],
          ["mobile", "0.0.1", [null, null]],
        ] as const) {
          query.mockClear()
          const res = await postHandoff({ event: "wallet_opened", platform, app_version })
          expect(res.status).toBe(204)
          expect(insertParams()[0]).toEqual([
            "wallet_opened",
            null,
            ...stored,
            null,
            JSON.stringify({}),
            clock,
          ])
        }
        expect(capture).not.toHaveBeenCalled()
      })

      it("keeps the ticket proof's rounded phases, and no device class or anything else", async () => {
        await postHandoff({
          event: "golden_ticket_proof",
          platform: "web-signup",
          props: {
            status: "ok",
            wasm_ms: 210.4,
            witness_ms: 1800,
            backend_ms: 2400,
            prove_ms: 9100,
            total_ms: 13510.6,
            cross_origin_isolated: true,
            hardware_concurrency: 6,
            viewport: "sm",
            owner: "0x" + "11".repeat(20),
          },
        })
        expect(JSON.parse(insertParams()[0][5] as string)).toEqual({
          status: "ok",
          wasm_ms: 210,
          witness_ms: 1800,
          backend_ms: 2400,
          prove_ms: 9100,
          total_ms: 13511,
        })
        expect(capture).not.toHaveBeenCalled()
      })

      it("rejects a body whose props are not an object", async () => {
        const res = await postHandoff({ event: "handoff_received", props: "accepted" })
        expect(res.status).toBe(400)
        expect(query).not.toHaveBeenCalled()
      })

      it("keeps an onboarding event's vocabulary, rounds its durations and drops the rest", async () => {
        await postHandoff({
          event: "onboarding_failed",
          platform: "web-signup",
          props: { step: "draw", code: "tag_taken", tag: "alice", address: "0xabc" },
        })
        await postHandoff({
          event: "onboarding_account_created",
          platform: "web-signup",
          props: {
            mode: "create",
            duration_ms: 1234.6,
            route: "paid",
            step: "draw",
            viewport: "sm",
          },
        })
        await postHandoff({
          event: "onboarding_tag_drawn",
          platform: "web-signup",
          props: { shuffle: true, tag: "alice" },
        })
        expect(insertParams().map((params) => JSON.parse(params[5] as string))).toEqual([
          { step: "draw", code: "tag_taken" },
          { mode: "create", duration_ms: 1235, route: "paid" },
          { shuffle: true },
        ])
      })

      it("keeps the app's code for a passkey iOS refused before any sheet", async () => {
        await postHandoff({
          event: "login_failed",
          platform: "ios",
          props: { method: "pinned", code: "passkey_unverified" },
        })
        await postHandoff({
          event: "onboarding_failed",
          platform: "ios",
          props: { step: "account", code: "passkey_unverified" },
        })
        expect(insertParams().map((params) => JSON.parse(params[5] as string))).toEqual([
          { method: "pinned", code: "passkey_unverified" },
          { step: "account", code: "passkey_unverified" },
        ])
      })

      it("keeps whether a completed signup resumed an earlier visit's passkey, as a boolean only", async () => {
        for (const resumed of [true, false, "yes"]) {
          const res = await postHandoff({
            event: "onboarding_completed",
            platform: "web-signup",
            props: { total_duration_ms: 1200, named: true, resumed },
          })
          expect(res.status).toBe(204)
        }
        expect(insertParams().map((params) => JSON.parse(params[5] as string))).toEqual([
          { total_duration_ms: 1200, named: true, resumed: true },
          { total_duration_ms: 1200, named: true, resumed: false },
          { total_duration_ms: 1200, named: true },
        ])
      })

      it("keeps a ticket signup's entry on its start and its passkey requests, and drops an unknown entry", async () => {
        await postHandoff({
          event: "onboarding_started",
          platform: "web-signup",
          props: { entry: "ticket", source: "direct" },
        })
        await postHandoff({
          event: "onboarding_create_attempted",
          platform: "web-signup",
          props: { attempt: "1", entry: "ticket" },
        })
        await postHandoff({
          event: "onboarding_create_attempted",
          platform: "web-signup",
          props: { attempt: "2+" },
        })
        await postHandoff({
          event: "onboarding_create_attempted",
          platform: "web-signup",
          props: { attempt: "1", entry: "campaign" },
        })
        expect(insertParams().map((params) => JSON.parse(params[5] as string))).toEqual([
          { entry: "ticket", source: "direct" },
          { attempt: "1", entry: "ticket" },
          { attempt: "2+" },
          { attempt: "1" },
        ])
        expect(capture).not.toHaveBeenCalled()
      })

      it("keeps the in-app card's moment, app, screen and control, and drops values outside them", async () => {
        await postHandoff({
          event: "onboarding_in_app_shown",
          platform: "web-signup",
          props: { when: "up_front", in_app: "ios_x", screen: "onboarding", url: "https://x" },
        })
        await postHandoff({
          event: "onboarding_in_app_exit",
          platform: "web-signup",
          props: {
            when: "after_miss",
            in_app: "android_other",
            screen: "enter",
            control: "copy_link",
          },
        })
        await postHandoff({
          event: "onboarding_in_app_exit",
          platform: "web-signup",
          props: {
            when: "after_override",
            in_app: "android_x",
            screen: "passkey",
            control: "try_anyway",
          },
        })
        expect(insertParams().map((params) => JSON.parse(params[5] as string))).toEqual([
          { when: "up_front", in_app: "ios_x", screen: "onboarding" },
          { when: "after_miss", in_app: "android_other", screen: "enter", control: "copy_link" },
          { in_app: "android_x" },
        ])
        for (const params of insertParams()) expect(params[4]).toBeNull()
        expect(capture).not.toHaveBeenCalled()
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
