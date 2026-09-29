import { describe, expect, it, vi } from "vitest"
import { campaignTagClaimedPreimage } from "@obsidion/core/constants"
import type { CampaignContext } from "../src/api/auth"
import { dbGet, dbRun, type Db } from "../src/api/db"
import type { OutboundEmail } from "../src/api/email"
import type { ServerEvent } from "../src/api/posthog"
import {
  DELIVERY_LEASE_MS,
  enableReminders,
  formatExpiry,
  recordTagClaimed,
  renderReminderEmail,
  RETRY_BACKOFF_MS,
  sendDueReminders,
  unsubscribeReminders,
  type ReminderDeps,
} from "../src/api/reminders"
import { recordReservation } from "../src/api/reservations"
import { createTestBackend, signInWithSiwe, testSigner, type TestBackend } from "./helpers"

const HOUR = 3_600_000

function fakeMailer(outcome: () => boolean = () => true) {
  const sent: OutboundEmail[] = []
  return {
    sent,
    mailer: {
      async send(email: OutboundEmail) {
        const ok = outcome()
        if (ok) sent.push(email)
        return ok
      },
    },
  }
}

function fakeEvents() {
  const captured: ServerEvent[] = []
  return {
    captured,
    events: async (events: ServerEvent[]) => {
      captured.push(...events)
    },
  }
}

async function backendWithMailer(campaign: Partial<CampaignContext> = {}) {
  const { sent, mailer } = fakeMailer()
  const { captured, events } = fakeEvents()
  const backend = await createTestBackend("http://localhost:3000", {
    campaign: { reminderMailer: mailer, serverEvents: events, ...campaign },
  })
  return { backend, sent, captured }
}

/** A signed-in user holding a reservation, the shape the reserve proxy leaves behind. */
async function reservedUser(
  backend: TestBackend,
  {
    email = "user@example.com" as string | null,
    endsAt = new Date(Date.now() + 5 * 24 * HOUR),
    handle = "taga",
    privateKey = undefined as `0x${string}` | undefined,
  } = {},
) {
  const signer = testSigner(privateKey)
  const jar = await signInWithSiwe(backend, signer)
  const user = await dbGet<{ id: string }>(
    backend.db as unknown as Db,
    `select w."user_id" as "id" from "walletAddress" w where lower(w."address") = ?`,
    [signer.address.toLowerCase()],
  )
  if (!user) throw new Error("siwe sign-in created no user")
  await dbRun(
    backend.db as unknown as Db,
    `update "user" set "handle" = ?, "email" = ?, "reserved_at" = ?, "reservation_ends_at" = ? where "id" = ?`,
    [handle, email, new Date().toISOString(), endsAt.toISOString(), user.id],
  )
  return { signer, jar, userId: user.id, endsAt, handle }
}

function enable(backend: TestBackend, cookie: string, timezone = "America/New_York") {
  return backend.handler(
    new Request(`${backend.baseURL}/api/reminders`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ timezone }),
    }),
  )
}

/** The notifications modal's contact save. */
function saveContact(backend: TestBackend, cookie: string, contactEmail: string) {
  return backend.handler(
    new Request(`${backend.baseURL}/api/auth/update-user`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ contactEmail }),
    }),
  )
}

function unsubscribeLink(email: OutboundEmail): string {
  const match = email.text.match(/Turn off reminders: (\S+)/)
  if (!match) throw new Error("no unsubscribe link in the email text")
  return match[1]
}

/** The unsubscribe page's button as a browser submits it: its form's action, resolved against the
 * page. */
function confirmUnsubscribe(html: string, page: string): Request {
  const action = html.match(/<form method="post" action="([^"<>]*)">/)?.[1]
  if (action === undefined) throw new Error("no confirmation form on the unsubscribe page")
  const decoded = action
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&")
  return new Request(new URL(decoded, page), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "",
  })
}

/** A mail client's RFC 8058 one-click. */
const oneClick = (link: string) =>
  new Request(link, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "List-Unsubscribe=One-Click",
  })

/** The wallet's signed claim report, as front-core sends it. */
async function reportClaim(
  backend: TestBackend,
  signer: ReturnType<typeof testSigner>,
  handle: string,
) {
  const timestamp = Math.floor(Date.now() / 1000)
  const signature = await signer.signMessage({
    message: campaignTagClaimedPreimage(signer.address, handle, timestamp),
  })
  return backend.handler(
    new Request(`${backend.baseURL}/api/registration/claimed`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ address: signer.address, handle, timestamp, signature }),
    }),
  )
}

/** A sender whose sends wait until the test settles each one. */
function heldMailer() {
  const calls: { email: OutboundEmail; settle: (accepted: boolean) => void }[] = []
  return {
    calls,
    mailer: {
      send: (email: OutboundEmail) =>
        new Promise<boolean>((settle) => calls.push({ email, settle })),
    },
    started: (n: number) => vi.waitFor(() => expect(calls).toHaveLength(n)),
  }
}

describe("enabling reminders", () => {
  it("sends the confirmation email with the pinned copy and records the opt-in", async () => {
    const { backend, sent, captured } = await backendWithMailer()
    const endsAt = new Date("2099-09-28T14:05:00.000Z")
    const { jar, userId } = await reservedUser(backend, { endsAt })

    const res = await enable(backend, jar.header())
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ enabled: true, confirmationSent: true, alreadyOn: false })

    expect(sent).toHaveLength(1)
    const email = sent[0]
    expect(email.to).toBe("user@example.com")
    expect(email.subject).toBe("Reminders on for @taga")
    expect(email.text).toContain(
      "Your reminders for @taga are on. We'll email you one day before your reservation ends so you don't lose the tag you picked.",
    )
    expect(email.text).toContain(
      "Your tag is reserved until September 28, 2099 at 10:05 EDT. If you'd rather not wait, you can claim it now and make it yours.",
    )
    expect(email.text).toContain(
      "Claim @taga: http://localhost:3000/?claim=taga&utm_source=email&utm_medium=reminder&utm_campaign=reserve-claim",
    )
    expect(email.text).toContain(
      "You're receiving this because you asked for reminders on zk.money. Turn off reminders: http://localhost:3000/api/reminders/unsubscribe?token=",
    )
    expect(email.headers?.["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click")

    const row = await dbGet<{ optedInAt: string | null; timezone: string | null }>(
      backend.db as unknown as Db,
      `select "reminder_opted_in_at" as "optedInAt", "reminder_timezone" as "timezone" from "user" where "id" = ?`,
      [userId],
    )
    expect(row?.optedInAt).toBeTruthy()
    expect(row?.timezone).toBe("America/New_York")

    expect(captured).toEqual([
      {
        event: "reminder_email_sent",
        properties: { type: "confirmation", tag: "taga", expiry_at: endsAt.toISOString() },
      },
    ])
  })

  it("is idempotent while on: a repeat refreshes nothing and resends nothing", async () => {
    const { backend, sent } = await backendWithMailer()
    const { jar } = await reservedUser(backend)
    await enable(backend, jar.header())
    const repeat = await enable(backend, jar.header())
    expect(await repeat.json()).toEqual({ enabled: true, confirmationSent: false, alreadyOn: true })
    expect(sent).toHaveLength(1)
  })

  it("refuses a user with no contact email, and one with no reservation", async () => {
    const { backend } = await backendWithMailer()
    const { jar } = await reservedUser(backend, { email: null })
    expect((await enable(backend, jar.header())).status).toBe(409)

    const bare = await signInWithSiwe(backend)
    expect((await enable(backend, bare.header())).status).toBe(409)
  })

  it("requires a session", async () => {
    const { backend } = await backendWithMailer()
    const res = await backend.handler(
      new Request(`${backend.baseURL}/api/reminders`, { method: "POST", body: "{}" }),
    )
    expect(res.status).toBe(401)
  })

  it("names the saved contact address to its owner, never the sign-in identifier", async () => {
    const { backend } = await backendWithMailer()
    const read = (cookie?: string) =>
      backend.handler(
        new Request(`${backend.baseURL}/api/reminders`, { headers: cookie ? { cookie } : {} }),
      )
    const { jar } = await reservedUser(backend)
    expect(await (await read(jar.header())).json()).toEqual({ contactEmail: "user@example.com" })
    const bare = await signInWithSiwe(backend)
    expect(await (await read(bare.header())).json()).toEqual({ contactEmail: null })
    expect((await read()).status).toBe(401)
  })
})

describe("the 24h expiry sweep", () => {
  async function sweepFixture(
    endsAt: Date,
    who: { handle?: string; privateKey?: `0x${string}` } = {},
  ) {
    const { backend, sent, captured } = await backendWithMailer()
    const user = await reservedUser(backend, { endsAt, ...who })
    await enable(backend, user.jar.header())
    const link = unsubscribeLink(sent[0])
    sent.length = 0
    captured.length = 0
    const deps: ReminderDeps = {
      mailer: {
        async send(email) {
          sent.push(email)
          return true
        },
      },
      events: async (events) => {
        captured.push(...events)
      },
      siteUrl: backend.baseURL,
    }
    return { backend, db: backend.db as unknown as Db, sent, captured, deps, link, ...user }
  }

  it("sends the reminder inside the window, once, with the pinned copy", async () => {
    const endsAt = new Date("2099-09-28T14:05:00.000Z")
    const now = new Date(endsAt.getTime() - 23 * HOUR)
    const { db, sent, captured, deps } = await sweepFixture(endsAt)

    expect(await sendDueReminders(db, deps, { now })).toEqual({ sent: 1, failed: 0 })
    expect(sent).toHaveLength(1)
    expect(sent[0].subject).toBe("@taga expires tomorrow")
    expect(sent[0].text).toContain(
      "Your reservation for @taga ends on September 28, 2099 at 10:05 EDT. After that, the tag goes back to the pool and anyone can take it.",
    )
    expect(sent[0].text).toContain(
      "Claiming takes about a minute. Sign in, pick how you want to claim, and the tag is yours.",
    )
    expect(captured).toEqual([
      {
        event: "reminder_email_sent",
        properties: { type: "expiry_24h", tag: "taga", expiry_at: endsAt.toISOString() },
      },
    ])

    // The ledger row absorbs every later sweep of the same deadline.
    expect(await sendDueReminders(db, deps, { now })).toEqual({ sent: 0, failed: 0 })
    expect(sent).toHaveLength(1)
  })

  it("sends nothing outside the window: too early, and already lapsed", async () => {
    const endsAt = new Date(Date.now() + 25 * HOUR)
    const { db, sent, deps } = await sweepFixture(endsAt)
    expect(await sendDueReminders(db, deps, { now: new Date() })).toEqual({ sent: 0, failed: 0 })
    expect(await sendDueReminders(db, deps, { now: new Date(endsAt.getTime() + 1000) })).toEqual({
      sent: 0,
      failed: 0,
    })
    expect(sent).toHaveLength(0)
  })

  it("a failed send backs off, then the sweep retries it", async () => {
    const endsAt = new Date(Date.now() + 23 * HOUR)
    const { db, sent, deps } = await sweepFixture(endsAt)
    let fail = true
    const flaky: ReminderDeps = {
      ...deps,
      mailer: {
        async send(email) {
          if (fail) return false
          sent.push(email)
          return true
        },
      },
    }
    const now = new Date()
    expect(await sendDueReminders(db, flaky, { now })).toEqual({ sent: 0, failed: 1 })
    fail = false
    const retryAt = new Date(now.getTime() + RETRY_BACKOFF_MS)
    expect(await sendDueReminders(db, flaky, { now: new Date(retryAt.getTime() - 1000) })).toEqual({
      sent: 0,
      failed: 0,
    })
    expect(await sendDueReminders(db, flaky, { now: retryAt })).toEqual({ sent: 1, failed: 0 })
    expect(sent).toHaveLength(1)
  })

  it("a reminder accepted for an address replaced mid-send goes to the new address, once", async () => {
    const endsAt = new Date(Date.now() + 23 * HOUR)
    const { backend, db, sent, deps, jar } = await sweepFixture(endsAt)
    const switching: ReminderDeps = {
      ...deps,
      mailer: {
        async send(email) {
          sent.push(email)
          expect((await saveContact(backend, jar.header(), "new@example.com")).status).toBe(200)
          return true
        },
      },
    }
    expect(await sendDueReminders(db, switching)).toEqual({ sent: 1, failed: 0 })
    expect(await sendDueReminders(db, deps)).toEqual({ sent: 1, failed: 0 })
    expect(await sendDueReminders(db, deps)).toEqual({ sent: 0, failed: 0 })
    expect(sent.map((e) => [e.to, e.subject])).toEqual([
      ["user@example.com", "@taga expires tomorrow"],
      ["new@example.com", "@taga expires tomorrow"],
    ])
  })

  it("a reminder owed to a replaced address still honors an opt-out, a claim and a lapse", async () => {
    const endsAt = new Date(Date.now() + 23 * HOUR)
    async function owedToNewAddress() {
      const fixture = await sweepFixture(endsAt)
      let token = ""
      const switching: ReminderDeps = {
        ...fixture.deps,
        mailer: {
          async send(email) {
            token = new URL(unsubscribeLink(email)).searchParams.get("token")!
            await saveContact(fixture.backend, fixture.jar.header(), "new@example.com")
            return true
          },
        },
      }
      expect(await sendDueReminders(fixture.db, switching)).toEqual({ sent: 1, failed: 0 })
      return { ...fixture, token }
    }

    const optedOut = await owedToNewAddress()
    expect(await unsubscribeReminders(optedOut.db, optedOut.token)).toBe(true)
    const claimed = await owedToNewAddress()
    expect((await reportClaim(claimed.backend, claimed.signer, claimed.handle)).status).toBe(200)
    const lapsed = await owedToNewAddress()
    for (const [fixture, now] of [
      [optedOut, new Date()],
      [claimed, new Date()],
      [lapsed, new Date(endsAt.getTime() + 1000)],
    ] as const) {
      expect(await sendDueReminders(fixture.db, fixture.deps, { now })).toEqual({
        sent: 0,
        failed: 0,
      })
      expect(fixture.sent).toHaveLength(0)
    }
  })

  it("skips a tag the wallet reported claimed", async () => {
    const endsAt = new Date(Date.now() + 23 * HOUR)
    const { backend, db, sent, deps, signer } = await sweepFixture(endsAt)

    const timestamp = Math.floor(Date.now() / 1000)
    const signature = await signer.signMessage({
      message: campaignTagClaimedPreimage(signer.address, "taga", timestamp),
    })
    const res = await backend.handler(
      new Request(`${backend.baseURL}/api/registration/claimed`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ address: signer.address, handle: "taga", timestamp, signature }),
      }),
    )
    expect(res.status).toBe(200)

    expect(await sendDueReminders(db, deps, { now: new Date() })).toEqual({ sent: 0, failed: 0 })
    expect(sent).toHaveLength(0)
  })

  it("skips a tag on the wallet's own claim notice, byte for byte", async () => {
    // front-core's CampaignClaimNotices.test.ts sends exactly this body for the key 0x11…11.
    const notice = {
      address: "0x19E7E376E7C213B7E7e7e46cc70A5dD086DAff2A",
      handle: "alice",
      timestamp: 1_790_000_000,
      signature:
        "0xbf0270faa9edbc5b2ebf0727e6bc7acdad4640a6e57a824d905569f0f6c201a01b28f60f6848c6624e1c8014f383007d5e2048e15e381e2200bf723ffdaf41d51c",
    }
    vi.useFakeTimers({ now: notice.timestamp * 1000, toFake: ["Date"] })
    try {
      const endsAt = new Date(Date.now() + 23 * HOUR)
      const { backend, db, sent, deps, signer } = await sweepFixture(endsAt, {
        handle: "alice",
        privateKey: `0x${"11".repeat(32)}`,
      })
      expect(signer.address).toBe(notice.address)

      const res = await backend.handler(
        new Request(`${backend.baseURL}/api/registration/claimed`, {
          method: "POST",
          headers: { "content-type": "application/json", "origin": "https://wallet.test" },
          body: JSON.stringify(notice),
        }),
      )
      expect(res.status).toBe(200)
      expect(await sendDueReminders(db, deps, { now: new Date() })).toEqual({ sent: 0, failed: 0 })
      expect(sent).toHaveLength(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it("a claim silences only its own reservation: a refreshed claimed tag stays quiet, a new tag is reminded", async () => {
    const { backend, db, sent, deps, signer } = await sweepFixture(
      new Date(Date.now() + 5 * 24 * HOUR),
    )
    expect((await reportClaim(backend, signer, "taga")).status).toBe(200)
    const holdIn = (ms: number) => String(Math.floor((Date.now() + ms) / 1000))

    await recordReservation(db, {
      keyId: signer.address,
      handle: "taga",
      holdDeadline: holdIn(20 * HOUR),
    })
    expect(await sendDueReminders(db, deps, { now: new Date() })).toEqual({ sent: 0, failed: 0 })

    await recordReservation(db, {
      keyId: signer.address,
      handle: "tagb",
      holdDeadline: holdIn(20 * HOUR),
    })
    expect(await sendDueReminders(db, deps, { now: new Date() })).toEqual({ sent: 1, failed: 0 })
    expect(sent.map((e) => e.subject)).toEqual(["@tagb expires tomorrow"])
  })

  it("a report for the tag reserved before is refused and stamps nothing", async () => {
    const { backend, db, sent, deps, signer, userId } = await sweepFixture(
      new Date(Date.now() + 5 * 24 * HOUR),
    )
    const holdDeadline = String(Math.floor((Date.now() + 20 * HOUR) / 1000))
    await recordReservation(db, { keyId: signer.address, handle: "tagb", holdDeadline })

    expect((await reportClaim(backend, signer, "taga")).status).toBe(409)
    // The stamp itself checks the handle, so a report read before the new reservation cannot land.
    expect(await recordTagClaimed(db, userId, "taga")).toBe(false)
    expect(await sendDueReminders(db, deps, { now: new Date() })).toEqual({ sent: 1, failed: 0 })
    expect(sent.map((e) => e.subject)).toEqual(["@tagb expires tomorrow"])
  })

  it("skips an unsubscribed user; re-enabling resends the confirmation and re-arms the sweep", async () => {
    const endsAt = new Date(Date.now() + 23 * HOUR)
    const { backend, sent, captured } = await backendWithMailer()
    const { jar } = await reservedUser(backend, { endsAt })
    await enable(backend, jar.header())
    const link = unsubscribeLink(sent[0])

    const page = await backend.handler(new Request(link))
    expect(page.status).toBe(200)
    const unsub = await backend.handler(confirmUnsubscribe(await page.text(), link))
    expect(unsub.status).toBe(200)
    expect(await unsub.text()).toContain("Reminder emails are off")

    const db = backend.db as unknown as Db
    const deps: ReminderDeps = {
      mailer: { send: async (e) => (sent.push(e), true) },
      events: async (events) => {
        captured.push(...events)
      },
      siteUrl: backend.baseURL,
    }
    expect(await sendDueReminders(db, deps, { now: new Date() })).toEqual({ sent: 0, failed: 0 })
    expect(sent).toHaveLength(1)

    const again = await enable(backend, jar.header())
    expect(await again.json()).toEqual({ enabled: true, confirmationSent: true, alreadyOn: false })
    expect(sent).toHaveLength(2)
    expect(await sendDueReminders(db, deps, { now: new Date() })).toEqual({ sent: 1, failed: 0 })
  })

  it("a scanner's HEAD or GET of the unsubscribe link changes nothing and the reminder still goes out", async () => {
    const { backend, db, sent, deps, link, userId } = await sweepFixture(
      new Date(Date.now() + 23 * HOUR),
    )
    const state = () =>
      dbGet<{ on: string | null; off: string | null }>(
        db,
        `select "reminder_opted_in_at" as "on", "reminder_unsubscribed_at" as "off"
         from "user" where "id" = ?`,
        [userId],
      )
    expect((await backend.handler(new Request(link, { method: "HEAD" }))).status).toBe(200)
    expect((await state())?.off, "after HEAD").toBeNull()
    const page = await backend.handler(new Request(link))
    expect(page.status).toBe(200)
    expect((await state())?.off, "after GET").toBeNull()
    expect((await state())?.on).toBeTruthy()

    expect(await sendDueReminders(db, deps, { now: new Date() })).toEqual({ sent: 1, failed: 0 })
    expect(sent.map((e) => e.subject)).toEqual(["@taga expires tomorrow"])
    expect(await page.text()).toContain("Turn off reminder emails?")
  })

  it("a mail client's one-click POST opts out", async () => {
    const { backend, db, deps, link } = await sweepFixture(new Date(Date.now() + 23 * HOUR))
    const res = await backend.handler(oneClick(link))
    expect(res.status).toBe(200)
    expect(await res.text()).toContain("Reminder emails are off")
    expect(await sendDueReminders(db, deps, { now: new Date() })).toEqual({ sent: 0, failed: 0 })
  })

  it("an unknown or repeated unsubscribe token answers exactly like a known one", async () => {
    const { backend, link } = await sweepFixture(new Date(Date.now() + 23 * HOUR))
    const token = new URL(link).searchParams.get("token")!
    const unknown = `${backend.baseURL}/api/reminders/unsubscribe?token=nope`
    const answer = async (req: Request) => {
      const res = await backend.handler(req)
      const body = (await res.text()).replace(`token=${token}`, "token=nope")
      return { status: res.status, body }
    }

    const page = await answer(new Request(link))
    expect(await answer(new Request(unknown))).toEqual(page)
    const recorded = await answer(oneClick(link))
    expect(recorded.body).toContain("Reminder emails are off")
    expect(await answer(oneClick(link))).toEqual(recorded)
    expect(await answer(oneClick(unknown))).toEqual(recorded)
    expect(await answer(confirmUnsubscribe(page.body, unknown))).toEqual(recorded)
  })

  it("the unsubscribe page carries the token into its form escaped", async () => {
    const { backend, db, deps } = await sweepFixture(new Date(Date.now() + 23 * HOUR))
    const token = `"><script>alert(1)</script><a href='x'>&amp;`
    const page = `${backend.baseURL}/api/reminders/unsubscribe?token=${encodeURIComponent(token)}`
    const html = await (await backend.handler(new Request(page))).text()
    expect(html).not.toContain("<script>")
    expect(html).not.toContain("<a href='x'>")
    const confirm = confirmUnsubscribe(html, page)
    expect(new URL(confirm.url).searchParams.get("token")).toBe(token)
    expect((await backend.handler(confirm)).status).toBe(200)
    expect(await sendDueReminders(db, deps, { now: new Date() })).toEqual({ sent: 1, failed: 0 })
  })
})

describe("the claim write-back", () => {
  it("refuses a stale timestamp, a bad signature, and a foreign handle", async () => {
    const { backend } = await backendWithMailer()
    const { signer } = await reservedUser(backend)
    const timestamp = Math.floor(Date.now() / 1000)
    const post = (body: object) =>
      backend.handler(
        new Request(`${backend.baseURL}/api/registration/claimed`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      )

    const stale = timestamp - 3_600
    const staleSig = await signer.signMessage({
      message: campaignTagClaimedPreimage(signer.address, "taga", stale),
    })
    expect(
      (
        await post({
          address: signer.address,
          handle: "taga",
          timestamp: stale,
          signature: staleSig,
        })
      ).status,
    ).toBe(401)

    const wrongKey = testSigner()
    const forged = await wrongKey.signMessage({
      message: campaignTagClaimedPreimage(signer.address, "taga", timestamp),
    })
    expect(
      (await post({ address: signer.address, handle: "taga", timestamp, signature: forged }))
        .status,
    ).toBe(401)

    const otherHandle = await signer.signMessage({
      message: campaignTagClaimedPreimage(signer.address, "tagb", timestamp),
    })
    expect(
      (
        await post({
          address: signer.address,
          handle: "tagb",
          timestamp,
          signature: otherHandle,
        })
      ).status,
    ).toBe(409)
  })
})

describe("expiry formatting", () => {
  const expiry = new Date("2026-09-28T14:05:00.000Z")

  it("renders in the user's zone", () => {
    expect(formatExpiry(expiry, "Asia/Tokyo")).toEqual({
      date: "September 28, 2026",
      time: "23:05",
      zone: "GMT+9",
    })
  })

  it("falls back to UTC, zone shown, for an absent or unknown zone", () => {
    const utc = { date: "September 28, 2026", time: "14:05", zone: "UTC" }
    expect(formatExpiry(expiry, null)).toEqual(utc)
    expect(formatExpiry(expiry, "Not/AZone")).toEqual(utc)
  })

  it("the rendered email escapes nothing away from the pinned copy", () => {
    const email = renderReminderEmail({
      type: "expiry_24h",
      tag: "taga",
      expiryAt: expiry,
      timezone: null,
      siteUrl: "http://localhost:3000",
      unsubscribeToken: "tok",
    })
    expect(email.subject).toBe("@taga expires tomorrow")
    expect(email.html).toContain("Claim @taga")
    expect(email.headers["List-Unsubscribe"]).toBe(
      "<http://localhost:3000/api/reminders/unsubscribe?token=tok>",
    )
  })
})

describe("the send ledger under failure and contention", () => {
  const MINUTE = 60_000

  async function twoDueUsers() {
    const { backend, sent, captured } = await backendWithMailer()
    const endsAt = new Date(Date.now() + 23 * HOUR)
    const a = await reservedUser(backend, { endsAt, handle: "taga", email: "a@example.com" })
    const b = await reservedUser(backend, { endsAt, handle: "tagb", email: "b@example.com" })
    await enable(backend, a.jar.header())
    await enable(backend, b.jar.header())
    sent.length = 0
    captured.length = 0
    const db = backend.db as unknown as Db
    const deps: ReminderDeps = {
      mailer: {
        async send(email) {
          sent.push(email)
          return true
        },
      },
      events: async (events) => {
        captured.push(...events)
      },
      siteUrl: backend.baseURL,
    }
    return { backend, db, sent, captured, deps, endsAt, a, b }
  }

  it("a lease older than the lease window is presumed interrupted and sent again; a live one is left alone", async () => {
    const { db, sent, deps, endsAt, a, b } = await twoDueUsers()
    const now = new Date()
    const lease = (userId: string, ageMs: number) =>
      dbRun(
        db,
        `insert into "reminder_email" ("id", "user_id", "type", "expiry_at", "claimed_at", "sent_at")
         values (?, ?, 'expiry_24h', ?, ?, null)`,
        [`lease-${userId}`, userId, endsAt.toISOString(), new Date(now.getTime() - ageMs).toISOString()],
      )
    await lease(a.userId, DELIVERY_LEASE_MS + MINUTE)
    await lease(b.userId, 30_000)

    expect(await sendDueReminders(db, deps, { now })).toEqual({ sent: 1, failed: 0 })
    expect(sent.map((e) => e.to)).toEqual(["a@example.com"])
    // The live lease runs out; the next sweep takes it.
    const later = new Date(now.getTime() + DELIVERY_LEASE_MS)
    expect(await sendDueReminders(db, deps, { now: later })).toEqual({ sent: 1, failed: 0 })
    expect(sent.map((e) => e.to)).toEqual(["a@example.com", "b@example.com"])
    expect(await sendDueReminders(db, deps, { now: later })).toEqual({ sent: 0, failed: 0 })
  })

  it("re-checks each recipient under the lease: an opt-out during the sweep is honoured", async () => {
    const { db, sent, deps, b } = await twoDueUsers()
    const tokenB = await dbGet<{ token: string }>(
      db,
      `select "reminder_unsubscribe_token" as "token" from "user" where "id" = ?`,
      [b.userId],
    )
    const racing: ReminderDeps = {
      ...deps,
      mailer: {
        async send(email) {
          sent.push(email)
          // B opts out while A's email is on the wire.
          if (email.to === "a@example.com") await unsubscribeReminders(db, tokenB!.token)
          return true
        },
      },
    }
    expect(await sendDueReminders(db, racing, { now: new Date() })).toEqual({ sent: 1, failed: 0 })
    expect(sent.map((e) => e.to)).toEqual(["a@example.com"])
  })

  it("caps the sends per invocation; the rest wait for the next tick", async () => {
    const { db, sent, deps } = await twoDueUsers()
    expect(await sendDueReminders(db, deps, { now: new Date(), maxSends: 1 })).toEqual({
      sent: 1,
      failed: 0,
    })
    expect(await sendDueReminders(db, deps, { now: new Date(), maxSends: 1 })).toEqual({
      sent: 1,
      failed: 0,
    })
    expect(sent).toHaveLength(2)
    expect(await sendDueReminders(db, deps, { now: new Date() })).toEqual({ sent: 0, failed: 0 })
  })

  it("the telemetry capture has completed when the sweep resolves", async () => {
    const { db, sent, captured, deps } = await twoDueUsers()
    const slow: ReminderDeps = {
      ...deps,
      events: async (events) => {
        await new Promise((r) => setTimeout(r, 30))
        captured.push(...events)
      },
    }
    await sendDueReminders(db, slow, { now: new Date() })
    expect(sent).toHaveLength(2)
    expect(captured).toHaveLength(2)
  })

  it("two concurrent first opt-ins send one confirmation, and its unsubscribe link is the stored token", async () => {
    const { backend, sent } = await backendWithMailer()
    const user = await reservedUser(backend)
    const [first, second] = await Promise.all([
      enable(backend, user.jar.header()),
      enable(backend, user.jar.header()),
    ])
    const bodies = [await first.json(), await second.json()]
    expect(bodies.filter((b) => b.alreadyOn)).toHaveLength(1)
    expect(sent).toHaveLength(1)
    const stored = await dbGet<{ token: string }>(
      backend.db as unknown as Db,
      `select "reminder_unsubscribe_token" as "token" from "user" where "id" = ?`,
      [user.userId],
    )
    expect(unsubscribeLink(sent[0])).toContain(`token=${stored!.token}`)
  })

  it("a confirmation the provider refused stays owed and the sweep delivers it once", async () => {
    let accept = false
    const { sent, mailer } = fakeMailer(() => accept)
    const { captured, events } = fakeEvents()
    const backend = await createTestBackend("http://localhost:3000", {
      campaign: { reminderMailer: mailer, serverEvents: events },
    })
    const user = await reservedUser(backend)
    const res = await enable(backend, user.jar.header())
    expect(await res.json()).toMatchObject({ enabled: true, confirmationSent: false })
    expect(sent).toHaveLength(0)

    const db = backend.db as unknown as Db
    const deps: ReminderDeps = { mailer, events, siteUrl: backend.baseURL }
    accept = true
    const retryAt = new Date(Date.now() + RETRY_BACKOFF_MS)
    expect(await sendDueReminders(db, deps, { now: retryAt })).toEqual({ sent: 1, failed: 0 })
    expect(sent[0].subject).toBe("Reminders on for @taga")
    expect(captured[0].properties).toMatchObject({ type: "confirmation", tag: "taga" })
    // Consent stood throughout: a repeat is a no-op, and nothing is owed any more.
    expect(await (await enable(backend, user.jar.header())).json()).toMatchObject({ alreadyOn: true })
    expect(await sendDueReminders(db, deps, { now: retryAt })).toEqual({ sent: 0, failed: 0 })
    expect(sent).toHaveLength(1)
  })

  it("confirmations the provider keeps refusing back off and cannot starve a due expiry reminder", async () => {
    const backend = await createTestBackend()
    const db = backend.db as unknown as Db
    const attempts: string[] = []
    const deps: ReminderDeps = {
      mailer: {
        async send(email) {
          attempts.push(email.to)
          return email.to === "healthy@example.com"
        },
      },
      events: null,
      siteUrl: backend.baseURL,
    }
    // The opt-ins below take their failed attempt just after this; a minute covers the setup.
    const firstTick = Date.now() + RETRY_BACKOFF_MS + MINUTE
    const addUser = async (id: string, endsAt: number) => {
      const now = new Date().toISOString()
      await dbRun(
        db,
        `insert into "user" ("id", "name", "sign_in_identifier", "email", "handle", "email_verified", "created_at", "updated_at", "reservation_ends_at")
         values (?, ?, ?, ?, ?, 0, ?, ?, ?)`,
        [
          id,
          id,
          `${id}@signin.invalid`,
          `${id}@example.com`,
          id,
          now,
          now,
          new Date(endsAt).toISOString(),
        ],
      )
      await enableReminders(db, deps, id, null)
    }
    // More refused confirmations than one sweep sends, and one user whose expiry reminder is due.
    const failing = Array.from({ length: 25 }, (_, i) => `refused${i}`)
    for (const id of failing) await addUser(id, firstTick + 5 * 24 * HOUR)
    await addUser("healthy", firstTick + 23 * HOUR)
    attempts.length = 0

    const tick = (n: number) =>
      sendDueReminders(db, deps, { now: new Date(firstTick + n * 5 * MINUTE) })
    expect(await tick(0)).toEqual({ sent: 1, failed: 19 })
    expect(attempts[0]).toBe("healthy@example.com")
    expect(await tick(1)).toEqual({ sent: 0, failed: 6 })
    // Every refused confirmation had one retry; each now waits out its backoff.
    expect(new Set(attempts.slice(1))).toEqual(new Set(failing.map((id) => `${id}@example.com`)))
    expect(attempts).toHaveLength(26)
    expect(await tick(2)).toEqual({ sent: 0, failed: 0 })
    expect(await tick(3)).toEqual({ sent: 0, failed: 19 })
  })

  it("an opt-in without a sender owes its confirmation; a configured sender delivers it after the usual backoff", async () => {
    const backend = await createTestBackend()
    const db = backend.db as unknown as Db
    const user = await reservedUser(backend)
    expect(await (await enable(backend, user.jar.header())).json()).toEqual({
      enabled: true,
      confirmationSent: false,
      alreadyOn: false,
    })
    const unconfigured: ReminderDeps = { mailer: null, events: null, siteUrl: backend.baseURL }
    expect(await sendDueReminders(db, unconfigured)).toEqual({ sent: 0, failed: 0 })

    let accept = false
    const { sent, mailer } = fakeMailer(() => accept)
    const configured: ReminderDeps = { ...unconfigured, mailer }
    const now = new Date()
    expect(await sendDueReminders(db, configured, { now })).toEqual({ sent: 0, failed: 1 })
    accept = true
    const retryAt = new Date(now.getTime() + RETRY_BACKOFF_MS)
    expect(
      await sendDueReminders(db, configured, { now: new Date(retryAt.getTime() - 1000) }),
    ).toEqual({
      sent: 0,
      failed: 0,
    })
    expect(await sendDueReminders(db, configured, { now: retryAt })).toEqual({ sent: 1, failed: 0 })
    expect(sent.map((e) => e.subject)).toEqual(["Reminders on for @taga"])
    expect(await sendDueReminders(db, configured, { now: retryAt })).toEqual({ sent: 0, failed: 0 })
  })

  describe("an opt-in whose earlier confirmation is still owed", () => {
    /** Opted in while the provider refused: the confirmation is owed, due at `retryAt`. */
    async function owedConfirmation() {
      const refusing = fakeMailer(() => false)
      const backend = await createTestBackend("http://localhost:3000", {
        campaign: { reminderMailer: refusing.mailer },
      })
      const db = backend.db as unknown as Db
      const user = await reservedUser(backend)
      await enable(backend, user.jar.header())
      const { token } = (await dbGet<{ token: string }>(
        db,
        `select "reminder_unsubscribe_token" as "token" from "user" where "id" = ?`,
        [user.userId],
      ))!
      const deps = (mailer: ReminderDeps["mailer"]): ReminderDeps => ({
        mailer,
        events: null,
        siteUrl: backend.baseURL,
      })
      const retryAt = Date.now() + RETRY_BACKOFF_MS
      return { backend, cookie: user.jar.header(), db, userId: user.userId, token, deps, retryAt }
    }

    it("re-enabling while the sweep sends it leaves that send in charge: one confirmation", async () => {
      const { db, userId, token, deps, retryAt } = await owedConfirmation()
      const held = heldMailer()
      const sweep = sendDueReminders(db, deps(held.mailer), { now: new Date(retryAt) })
      await held.started(1)

      await unsubscribeReminders(db, token)
      const later = fakeMailer()
      expect(await enableReminders(db, deps(later.mailer), userId, null)).toEqual({
        kind: "enabled",
        confirmationSent: false,
      })
      held.calls[0].settle(true)
      expect(await sweep).toEqual({ sent: 1, failed: 0 })

      expect(
        await sendDueReminders(db, deps(later.mailer), {
          now: new Date(retryAt + RETRY_BACKOFF_MS),
        }),
      ).toEqual({ sent: 0, failed: 0 })
      expect(later.sent).toHaveLength(0)
    })

    it("when that send is refused, the re-enabled confirmation stays owed and goes out once", async () => {
      const { db, userId, token, deps, retryAt } = await owedConfirmation()
      const held = heldMailer()
      const sweep = sendDueReminders(db, deps(held.mailer), { now: new Date(retryAt) })
      await held.started(1)
      await unsubscribeReminders(db, token)
      const later = fakeMailer()
      await enableReminders(db, deps(later.mailer), userId, null)
      held.calls[0].settle(false)
      expect(await sweep).toEqual({ sent: 0, failed: 1 })

      const next = new Date(retryAt + RETRY_BACKOFF_MS)
      expect(await sendDueReminders(db, deps(later.mailer), { now: next })).toEqual({
        sent: 1,
        failed: 0,
      })
      expect(await sendDueReminders(db, deps(later.mailer), { now: next })).toEqual({
        sent: 0,
        failed: 0,
      })
      expect(later.sent.map((e) => e.subject)).toEqual(["Reminders on for @taga"])
    })

    describe("re-enabled with another address", () => {
      /** The sweep's send to the old address is on the wire; the user opts out, saves a new
       * address and opts back in. */
      async function switchedMidSend() {
        const owed = await owedConfirmation()
        const held = heldMailer()
        const sweep = sendDueReminders(owed.db, owed.deps(held.mailer), {
          now: new Date(owed.retryAt),
        })
        await held.started(1)
        expect(held.calls[0].email.to).toBe("user@example.com")
        await unsubscribeReminders(owed.db, owed.token)
        expect((await saveContact(owed.backend, owed.cookie, "new@example.com")).status).toBe(200)
        const later = fakeMailer()
        expect(await enableReminders(owed.db, owed.deps(later.mailer), owed.userId, null)).toEqual({
          kind: "enabled",
          confirmationSent: false,
        })
        return { ...owed, held, sweep, later }
      }

      it("the old send's acceptance is no receipt: the new address gets one confirmation", async () => {
        const { db, deps, retryAt, held, sweep, later } = await switchedMidSend()
        held.calls[0].settle(true)
        expect(await sweep).toEqual({ sent: 1, failed: 0 })

        // Owed and untried, so no backoff.
        expect(await sendDueReminders(db, deps(later.mailer), { now: new Date(retryAt) })).toEqual({
          sent: 1,
          failed: 0,
        })
        expect(
          await sendDueReminders(db, deps(later.mailer), {
            now: new Date(retryAt + RETRY_BACKOFF_MS),
          }),
        ).toEqual({ sent: 0, failed: 0 })
        expect(later.sent.map((e) => [e.to, e.subject])).toEqual([
          ["new@example.com", "Reminders on for @taga"],
        ])
      })

      it("the old send refused: the new address gets one confirmation after the backoff", async () => {
        const { db, deps, retryAt, held, sweep, later } = await switchedMidSend()
        held.calls[0].settle(false)
        expect(await sweep).toEqual({ sent: 0, failed: 1 })

        const retry = retryAt + RETRY_BACKOFF_MS
        expect(
          await sendDueReminders(db, deps(later.mailer), { now: new Date(retry - 1000) }),
        ).toEqual({ sent: 0, failed: 0 })
        expect(await sendDueReminders(db, deps(later.mailer), { now: new Date(retry) })).toEqual({
          sent: 1,
          failed: 0,
        })
        expect(await sendDueReminders(db, deps(later.mailer), { now: new Date(retry) })).toEqual({
          sent: 0,
          failed: 0,
        })
        expect(later.sent.map((e) => e.to)).toEqual(["new@example.com"])
      })

      it("after the old send's receipt, the re-enable itself sends to the new address", async () => {
        const { backend, cookie, db, userId, token, deps, retryAt } = await owedConfirmation()
        const first = fakeMailer()
        expect(await sendDueReminders(db, deps(first.mailer), { now: new Date(retryAt) })).toEqual({
          sent: 1,
          failed: 0,
        })
        await unsubscribeReminders(db, token)
        expect((await saveContact(backend, cookie, "new@example.com")).status).toBe(200)
        const later = fakeMailer()
        expect(await enableReminders(db, deps(later.mailer), userId, null)).toEqual({
          kind: "enabled",
          confirmationSent: true,
        })
        expect(
          await sendDueReminders(db, deps(later.mailer), {
            now: new Date(retryAt + RETRY_BACKOFF_MS),
          }),
        ).toEqual({ sent: 0, failed: 0 })
        expect(first.sent.map((e) => e.to)).toEqual(["user@example.com"])
        expect(later.sent.map((e) => e.to)).toEqual(["new@example.com"])
      })
    })

    it("a send its recipient opted out of mid-sweep stays owed, and re-enabling sends it", async () => {
      const refusing = fakeMailer(() => false)
      const backend = await createTestBackend("http://localhost:3000", {
        campaign: { reminderMailer: refusing.mailer },
      })
      const db = backend.db as unknown as Db
      const a = await reservedUser(backend, { handle: "taga", email: "a@example.com" })
      const b = await reservedUser(backend, { handle: "tagb", email: "b@example.com" })
      await enable(backend, a.jar.header())
      await enable(backend, b.jar.header())
      const { token } = (await dbGet<{ token: string }>(
        db,
        `select "reminder_unsubscribe_token" as "token" from "user" where "id" = ?`,
        [b.userId],
      ))!
      const sent: string[] = []
      const deps: ReminderDeps = {
        mailer: {
          async send(email) {
            sent.push(email.to)
            // B opts out after the sweep listed it, while A's confirmation is on the wire.
            if (email.to === "a@example.com") await unsubscribeReminders(db, token)
            return true
          },
        },
        events: null,
        siteUrl: backend.baseURL,
      }
      const now = new Date(Date.now() + RETRY_BACKOFF_MS)
      expect(await sendDueReminders(db, deps, { now })).toEqual({ sent: 1, failed: 0 })
      const owedToB = await dbGet<{ n: number }>(
        db,
        `select count(*) as "n" from "reminder_email" where "user_id" = ? and "sent_at" is null`,
        [b.userId],
      )
      expect(Number(owedToB?.n)).toBe(1)

      expect(await enableReminders(db, deps, b.userId, null)).toEqual({
        kind: "enabled",
        confirmationSent: true,
      })
      expect(sent).toEqual(["a@example.com", "b@example.com"])
    })

    /** Two attempts at one send: the first stalls past its lease, the second takes it over. */
    async function takenOver() {
      const owed = await owedConfirmation()
      const stale = heldMailer()
      const first = sendDueReminders(owed.db, owed.deps(stale.mailer), {
        now: new Date(owed.retryAt),
      })
      await stale.started(1)
      const successor = heldMailer()
      const takeoverAt = new Date(owed.retryAt + DELIVERY_LEASE_MS)
      const second = sendDueReminders(owed.db, owed.deps(successor.mailer), { now: takeoverAt })
      await successor.started(1)
      return { ...owed, stale, first, successor, second, takeoverAt }
    }

    it("an attempt that lost its lease records no receipt, so a refused successor is retried", async () => {
      const { db, deps, stale, first, successor, second, takeoverAt } = await takenOver()
      stale.calls[0].settle(true)
      await first
      const third = fakeMailer()
      // The successor still holds a live lease.
      expect(await sendDueReminders(db, deps(third.mailer), { now: takeoverAt })).toEqual({
        sent: 0,
        failed: 0,
      })
      successor.calls[0].settle(false)
      expect(await second).toEqual({ sent: 0, failed: 1 })
      const retry = new Date(takeoverAt.getTime() + RETRY_BACKOFF_MS)
      expect(await sendDueReminders(db, deps(third.mailer), { now: retry })).toEqual({
        sent: 1,
        failed: 0,
      })
    })

    it("an attempt that lost its lease leaves it alone when the address changed too", async () => {
      const { backend, cookie, db, deps, stale, first, successor, second, takeoverAt } =
        await takenOver()
      expect((await saveContact(backend, cookie, "new@example.com")).status).toBe(200)
      stale.calls[0].settle(true)
      await first
      const third = fakeMailer()
      // The successor still holds a live lease.
      expect(await sendDueReminders(db, deps(third.mailer), { now: takeoverAt })).toEqual({
        sent: 0,
        failed: 0,
      })
      successor.calls[0].settle(true)
      expect(await second).toEqual({ sent: 1, failed: 0 })
      expect(await sendDueReminders(db, deps(third.mailer), { now: takeoverAt })).toEqual({
        sent: 1,
        failed: 0,
      })
      expect(third.sent.map((e) => e.to)).toEqual(["new@example.com"])
    })

    it("an attempt that lost its lease cannot release it, so the successor's receipt holds", async () => {
      const { db, deps, stale, first, successor, second, takeoverAt } = await takenOver()
      stale.calls[0].settle(false)
      await first
      successor.calls[0].settle(true)
      expect(await second).toEqual({ sent: 1, failed: 0 })
      const third = fakeMailer()
      const later = new Date(takeoverAt.getTime() + 2 * RETRY_BACKOFF_MS)
      expect(await sendDueReminders(db, deps(third.mailer), { now: later })).toEqual({
        sent: 0,
        failed: 0,
      })
      expect(third.sent).toHaveLength(0)
    })
  })

  it("the claim CTA names the tag, with the reminder UTMs", () => {
    const email = renderReminderEmail({
      type: "expiry_24h",
      tag: "taga",
      expiryAt: new Date(),
      timezone: null,
      siteUrl: "https://launch.zk.money/",
      unsubscribeToken: "t",
    })
    expect(email.text).toContain(
      "https://launch.zk.money/?claim=taga&utm_source=email&utm_medium=reminder&utm_campaign=reserve-claim",
    )
  })
})
