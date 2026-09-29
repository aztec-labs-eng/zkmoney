// A reminder email's unsubscribe link, followed from a browser or a mail client that holds no
// curtain credentials, through each edge with the curtain on and on to the API.
import crypto from "node:crypto"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import vm from "node:vm"
import { afterEach, describe, expect, it, vi } from "vitest"
import { dbGet, dbRun, type Db } from "../src/api/db"
import type { OutboundEmail } from "../src/api/email"
import { enableReminders, EXPIRY_REMINDER_LEAD_MS, sendDueReminders } from "../src/api/reminders"
import middleware from "../middleware"
import { createTestBackend, type TestBackend } from "./helpers"

const CREDENTIAL = `Basic ${Buffer.from("user:pass").toString("base64")}`
const KEYS: Record<string, string> = {
  "basic-auth": CREDENTIAL,
  "preview-basic-auth": CREDENTIAL,
  "origin-secret": "0123456789abcdef0123456789abcdef",
}

interface CfRequest {
  method: string
  uri: string
  querystring: Record<string, { value: string }>
  headers: Record<string, { value: string }>
  cookies: Record<string, { value: string }>
}
type CfHandler = (event: {
  viewer: { ip: string }
  request: CfRequest
}) => Promise<CfRequest | { statusCode: number }>

/** A CloudFront function source run as CloudFront would, over a KeyValueStore stub. */
function cloudFront(path: string, placeholders: Record<string, string> = {}): CfHandler {
  let source = readFileSync(fileURLToPath(new URL(`../../../${path}`, import.meta.url)), "utf8")
    .replace(/import cf from ["']cloudfront["'];?/, "")
    .replace(/import crypto from ["']crypto["'];?/, "")
  for (const [name, value] of Object.entries(placeholders)) {
    source = source.replace(`\${${name}}`, value)
  }
  const cf = {
    kvs: () => ({
      exists: async (key: string) => key in KEYS,
      get: async (key: string) => {
        if (!(key in KEYS)) throw new Error(`KeyNotFound: ${key}`)
        return KEYS[key]
      },
    }),
  }
  return vm.runInContext(`${source}\nhandler`, vm.createContext({ cf, crypto })) as CfHandler
}

/** The request as each edge forwards it to the API, or its own answer. */
type Edge = (request: Request) => Promise<Request | number>

function viaCloudFront(handler: CfHandler, host: string): Edge {
  return async (request) => {
    const url = new URL(request.url)
    const out = await handler({
      viewer: { ip: "203.0.113.5" },
      request: {
        method: request.method,
        uri: url.pathname,
        querystring: Object.fromEntries([...url.searchParams].map(([k, v]) => [k, { value: v }])),
        headers: { host: { value: host } },
        cookies: {},
      },
    })
    if ("statusCode" in out) return out.statusCode
    expect(out.uri).toBe(url.pathname)
    expect(out.headers["x-campaign-origin-verify"]?.value).toBe(KEYS["origin-secret"])
    return request
  }
}

const EDGES: Record<string, Edge> = {
  "vercel middleware": async (request) => {
    const out = await middleware(request.clone())
    return out?.status === 401 ? 401 : request
  },
  "aws site": viaCloudFront(
    cloudFront("iac/launch-campaign/function/viewer-request.js.tftpl", {
      mode: "site",
      basic_auth_required: "true",
      site_host: "",
      invite_host: "",
      preview_host_suffix: "",
    }),
    "launch.zk.money",
  ),
  "shared preview host": viaCloudFront(
    cloudFront("iac/modules/app-tier/modules/web-wallet/preview-host/function/viewer-request.js"),
    "launch-pr-1878.preview.zk.money",
  ),
}

/** A reserved tag in its reminder window, reminders on; the confirmation's unsubscribe link. */
async function optedIn(backend: TestBackend, id: string) {
  const db = backend.db as unknown as Db
  const now = new Date().toISOString()
  const endsAt = new Date(Date.now() + EXPIRY_REMINDER_LEAD_MS - 3_600_000).toISOString()
  await dbRun(
    db,
    `insert into "user" ("id", "name", "sign_in_identifier", "email", "handle", "email_verified",
       "created_at", "updated_at", "reservation_ends_at")
     values (?, ?, ?, ?, ?, 0, ?, ?, ?)`,
    [id, id, `${id}@signin.invalid`, `${id}@example.com`, id, now, now, endsAt],
  )
  const sent: OutboundEmail[] = []
  const mailer = { send: async (email: OutboundEmail) => (sent.push(email), true) }
  await enableReminders(db, { mailer, events: null, siteUrl: backend.baseURL }, id, null)
  return new URL(sent[0].headers!["List-Unsubscribe"].slice(1, -1))
}

const optedOut = async (backend: TestBackend, id: string) =>
  (
    await dbGet<{ at: string | null }>(
      backend.db as unknown as Db,
      `select "reminder_unsubscribed_at" as "at" from "user" where "id" = ?`,
      [id],
    )
  )?.at != null

describe("the unsubscribe link behind the basic-auth curtain", () => {
  afterEach(() => vi.unstubAllEnvs())

  it("through every edge the footer link only asks, and its button or a one-click POST opts out; the sweep skips only those", async () => {
    vi.stubEnv("BASIC_AUTH_USER", "user")
    vi.stubEnv("BASIC_AUTH_PASS", "pass")
    const backend = await createTestBackend()
    let n = 0
    /** The request through `edge` and on to the API. */
    const send = async (edge: Edge, request: Request, label: string) => {
      const forwarded = await edge(request)
      expect(forwarded, label).toBeInstanceOf(Request)
      const res = await backend.handler(forwarded as Request)
      expect(res.status, label).toBe(200)
      return res.text()
    }
    const form = { "content-type": "application/x-www-form-urlencoded" }
    const scanned: string[] = []
    for (const [name, edge] of Object.entries(EDGES)) {
      const viaButton = `u${n++}`
      let link = await optedIn(backend, viaButton)
      const page = await send(edge, new Request(link), `${name} GET`)
      expect(await optedOut(backend, viaButton), `${name} GET`).toBe(false)
      const action = page.match(/<form method="post" action="([^"<>]*)">/)?.[1]
      expect(action, `${name} GET`).toBeDefined()
      const button = new URL(action!.replaceAll("&amp;", "&"), link)
      await send(edge, new Request(button, { method: "POST", headers: form, body: "" }), name)
      expect(await optedOut(backend, viaButton), `${name} button`).toBe(true)

      const viaOneClick = `u${n++}`
      link = await optedIn(backend, viaOneClick)
      const body = "List-Unsubscribe=One-Click"
      await send(edge, new Request(link, { method: "POST", headers: form, body }), name)
      expect(await optedOut(backend, viaOneClick), `${name} one-click`).toBe(true)

      const viaScanner = `u${n++}`
      scanned.push(`${viaScanner}@example.com`)
      await send(edge, new Request(await optedIn(backend, viaScanner)), `${name} scanner`)
    }
    await optedIn(backend, "control")

    const sent: string[] = []
    const mailer = { send: async (email: OutboundEmail) => (sent.push(email.to), true) }
    const deps = { mailer, events: null, siteUrl: backend.baseURL }
    expect(await sendDueReminders(backend.db as unknown as Db, deps)).toEqual({
      sent: scanned.length + 1,
      failed: 0,
    })
    expect(sent.sort()).toEqual([...scanned, "control@example.com"].sort())
  })

  it("the reminders routes beside it still need the curtain on every edge", async () => {
    vi.stubEnv("BASIC_AUTH_USER", "user")
    vi.stubEnv("BASIC_AUTH_PASS", "pass")
    const base = "https://launch.zk.money"
    for (const [name, edge] of Object.entries(EDGES)) {
      for (const [method, path] of [
        ["GET", "/api/reminders"],
        ["POST", "/api/reminders"],
        ["HEAD", "/api/reminders/unsubscribe?token=t"],
        ["OPTIONS", "/api/reminders/unsubscribe?token=t"],
        ["GET", "/api/reminders/unsubscribe/?token=t"],
        ["POST", "/api/auth/update-user"],
      ]) {
        expect(
          await edge(new Request(`${base}${path}`, { method })),
          `${name} ${method} ${path}`,
        ).toBe(401)
      }
    }
  })
})
