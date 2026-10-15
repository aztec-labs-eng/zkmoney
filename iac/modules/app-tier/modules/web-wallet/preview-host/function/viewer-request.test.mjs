// node --test iac/modules/app-tier/modules/web-wallet/preview-host/function/viewer-request.test.mjs
import assert from "node:assert/strict"
import crypto from "node:crypto"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import vm from "node:vm"

const WALLET = "wallet-pr-812.preview.zk.money"
const CAMPAIGN = "launch-pr-812.preview.zk.money"
const CREDENTIAL = "Basic cHJldmlldzpwYXNz"
const ORIGIN_SECRET = "0123456789abcdef0123456789abcdef"
const KEYS = { "preview-basic-auth": CREDENTIAL, "origin-secret": ORIGIN_SECRET }

function load(keys, readError = null, basicAuthRequired = true) {
  const source = readFileSync(new URL("./viewer-request.js", import.meta.url), "utf8")
    .replace("import cf from 'cloudfront';", "")
    .replace("import crypto from 'crypto';", "")
    .replace("${basic_auth_required}", String(basicAuthRequired))
  const context = {
    crypto,
    cf: {
      kvs: () => ({
        exists: async (key) => key in keys,
        get: async (key) => {
          if (readError) throw readError
          if (key in keys) return keys[key]
          throw new Error("KeyNotFound")
        },
      }),
    },
  }
  vm.createContext(context)
  vm.runInContext(`${source}\nthis.handler = handler;`, context)
  return context.handler
}

const request = (host, uri, authorization, extra = {}, cookies = {}, method = "GET") => ({
  viewer: { ip: "203.0.113.5" },
  request: {
    uri,
    method,
    headers: {
      ...(host ? { host: { value: host } } : {}),
      ...(authorization ? { authorization: { value: authorization } } : {}),
      ...Object.fromEntries(Object.entries(extra).map(([k, v]) => [k, { value: v }])),
    },
    cookies,
  },
})

/** The cookies a browser holds after `authorization` rode a successful request to `host`. */
function rememberedCookies(host, authorization) {
  const source = readFileSync(new URL("./viewer-response.js", import.meta.url), "utf8").replace(
    "import crypto from 'crypto';",
    "",
  )
  const context = { crypto }
  vm.createContext(context)
  vm.runInContext(`${source}\nthis.handler = handler;`, context)
  const event = { ...request(host, "/", authorization), response: { statusCode: 200, headers: {}, cookies: {} } }
  const issued = context.handler(event).cookies
  return Object.fromEntries(Object.entries(issued).map(([name, { value }]) => [name, { value }]))
}
const status = async (handler, ...args) => (await handler(request(...args))).statusCode
const uri = async (handler, ...args) => (await handler(request(...args))).uri

test("unknown hosts 404 before any credential check", async () => {
  const handler = load(KEYS)
  for (const host of ["preview.zk.money", "pr-812.preview.zk.money", "d123.cloudfront.net", undefined]) {
    assert.equal(await status(handler, host, "/", CREDENTIAL), 404, String(host))
  }
})

test("required mode: missing, canonical-only or unreadable key is 503", async () => {
  for (const handler of [load({}), load({ "basic-auth": CREDENTIAL }), load(KEYS, new Error("KVS"))]) {
    assert.equal(await status(handler, WALLET, "/", CREDENTIAL), 503)
    assert.equal(await status(handler, CAMPAIGN, "/api/auth/get-session", CREDENTIAL), 503)
  }
})

test("public mode opens both hosts without the key but keeps failures closed", async () => {
  const publicHandler = load({ "origin-secret": ORIGIN_SECRET }, null, false)
  assert.equal(await uri(publicHandler, WALLET, "/"), "/previews/wallet-pr-812/index.html")
  assert.equal(await uri(publicHandler, CAMPAIGN, "/"), "/campaign/previews/launch-pr-812/index.html")
  const api = await publicHandler(request(CAMPAIGN, "/api/auth/get-session"))
  assert.equal(api.headers["x-campaign-origin-verify"].value, ORIGIN_SECRET)

  const armed = load(KEYS, null, false)
  const unavailable = load(KEYS, new Error("KVS"), false)
  for (const host of [WALLET, CAMPAIGN]) {
    assert.equal(await status(armed, host, "/"), 401)
    assert.equal(await status(unavailable, host, "/"), 503)
  }
  assert.equal(await status(load({}, null, false), CAMPAIGN, "/api/auth/get-session"), 503)
})

test("wallet hosts: preview credential required; campaign paths do not exist", async () => {
  const handler = load(KEYS)
  for (const u of ["/", "/svc/usage", "/settings", "/bridge.html"]) {
    const out = await handler(request(WALLET, u))
    assert.equal(out.statusCode, 401, u)
    assert.equal(out.headers["www-authenticate"].value, 'Basic realm="zk.money wallet"')
  }
  assert.equal(await uri(handler, WALLET, "/activity", CREDENTIAL), "/previews/wallet-pr-812/index.html")
  assert.equal(await uri(handler, WALLET, "/assets/nope", CREDENTIAL), "/previews/wallet-pr-812/assets/nope")
  assert.equal(await uri(handler, WALLET, "/svc/usage/events", CREDENTIAL), "/svc/usage/events")
  for (const u of ["/api/admission/verify", "/invite/bcdfghj"]) {
    assert.equal(await status(handler, WALLET, u, CREDENTIAL), 404, u)
  }
})

test("wallet hosts: GET and HEAD of /og.png, /favicon.png, /link, /request and /pay/<tag> pass without the credential", async () => {
  const served = [
    ["/og.png", "/previews/wallet-pr-812/og.png"],
    ["/favicon.png", "/previews/wallet-pr-812/favicon.png"],
    ["/link", "/previews/wallet-pr-812/link.html"],
    ["/request", "/previews/wallet-pr-812/request.html"],
    ["/pay/alice", "/previews/wallet-pr-812/pay.html"],
  ]
  // The exemption never reads the key, so it holds while a missing or unreadable key still 503s the rest.
  for (const handler of [load(KEYS), load({}), load(KEYS, new Error("KVS"))]) {
    for (const [u, target] of served) {
      for (const method of ["GET", "HEAD"]) {
        const out = await handler(request(WALLET, u, undefined, {}, {}, method))
        assert.equal(out.uri, target, `${method} ${u}`)
        assert.equal(out.headers.authorization, undefined)
      }
    }
    assert.ok([401, 503].includes(await status(handler, WALLET, "/")))
  }
  const handler = load(KEYS)
  for (const [u] of served) {
    for (const method of ["POST", "OPTIONS", "PUT", "PATCH", "DELETE"]) {
      assert.equal((await handler(request(WALLET, u, undefined, {}, {}, method))).statusCode, 401, `${method} ${u}`)
    }
    // A campaign host is not a wallet: its own public list applies there, and it has no /link page.
    assert.equal(await status(handler, CAMPAIGN, u), u === "/og.png" ? undefined : 401, `campaign ${u}`)
    for (const host of ["preview.zk.money", "pr-812.preview.zk.money", "d123.cloudfront.net", undefined]) {
      assert.equal(await status(handler, host, u), 404, `${host}${u}`)
    }
  }
  for (const u of [
    "/",
    "/index.html",
    "/claim",
    "/claim/",
    "/claim/alice",
    "/links",
    "/link/",
    "/link/x",
    "/link.html",
    "/requests",
    "/request/",
    "/request/x",
    "/pay",
    "/pay/",
    "/pay/alice/x",
    "/pay/alice.html",
    "/og.png/",
    "/OG.png",
    "/assets/og.png",
    "/assets/app.js",
    "/svc/usage",
    "/%6Cink",
  ]) {
    assert.equal(await status(handler, WALLET, u), 401, u)
  }
  assert.equal(await uri(handler, WALLET, "/claim", CREDENTIAL), "/previews/wallet-pr-812/index.html")
  // The link pages are what the credential opens too; nothing under them is a link page, and a
  // campaign host has none.
  assert.equal(await uri(handler, WALLET, "/link", CREDENTIAL), "/previews/wallet-pr-812/link.html")
  assert.equal(await uri(handler, WALLET, "/request", CREDENTIAL), "/previews/wallet-pr-812/request.html")
  assert.equal(await uri(handler, WALLET, "/pay/alice", CREDENTIAL), "/previews/wallet-pr-812/pay.html")
  for (const u of ["/link/", "/link/x", "/request/x", "/links", "/pay/", "/pay/alice/x"]) {
    assert.equal(await uri(handler, WALLET, u, CREDENTIAL), "/previews/wallet-pr-812/index.html", u)
  }
  assert.equal(await uri(handler, WALLET, "/link.html", CREDENTIAL), "/previews/wallet-pr-812/link.html")
  for (const u of ["/link", "/request"]) {
    assert.equal(await uri(handler, CAMPAIGN, u, CREDENTIAL), "/campaign/previews/launch-pr-812/index.html", u)
  }
})

test("campaign hosts: credential required except on the campaign's public paths; /svc does not exist", async () => {
  const handler = load(KEYS)
  for (const u of ["/", "/api/auth/get-session", "/invite/nope", "/invite/bcdfghj", "/api/invite-visit/bcdfghj", "/bridge.html"]) {
    const out = await handler(request(CAMPAIGN, u))
    assert.equal(out.statusCode, 401, u)
    assert.equal(out.headers["www-authenticate"].value, 'Basic realm="zk.money launch campaign"')
  }
  assert.equal(await uri(handler, CAMPAIGN, "/og.png"), "/campaign/previews/launch-pr-812/og.png")
  for (const u of ["/api/admission/verify", "/api/registration/claimed", "/api/og-images/abc.png"]) {
    assert.equal(await uri(handler, CAMPAIGN, u), u, u)
  }
  for (const u of ["/invite/bcdfghj", "/api/invite-visit/bcdfghj"]) {
    assert.equal(await uri(handler, CAMPAIGN, u, CREDENTIAL), u, u)
  }
  assert.equal(await uri(handler, CAMPAIGN, "/invites", CREDENTIAL), "/campaign/previews/launch-pr-812/index.html")
  assert.equal(await uri(handler, CAMPAIGN, "/assets/i.js", CREDENTIAL), "/campaign/previews/launch-pr-812/assets/i.js")
  assert.equal(await status(handler, CAMPAIGN, "/svc/usage", CREDENTIAL), 404)
})

test("campaign hosts: the reminder emails' unsubscribe GET and one-click POST pass uncredentialed, stamped; nothing else there", async () => {
  const handler = load(KEYS)
  for (const method of ["GET", "POST"]) {
    const out = await handler(request(CAMPAIGN, "/api/reminders/unsubscribe", null, {}, {}, method))
    assert.equal(out.uri, "/api/reminders/unsubscribe", method)
    assert.equal(out.headers["x-campaign-origin-verify"].value, ORIGIN_SECRET, method)
  }
  for (const method of ["HEAD", "OPTIONS", "PUT"]) {
    const out = await handler(request(CAMPAIGN, "/api/reminders/unsubscribe", null, {}, {}, method))
    assert.equal(out.statusCode, 401, method)
  }
  for (const [method, u] of [["GET", "/api/reminders"], ["POST", "/api/reminders"], ["GET", "/api/reminders/unsubscribe/"], ["POST", "/api/auth/update-user"]]) {
    const out = await handler(request(CAMPAIGN, u, null, {}, {}, method))
    assert.equal(out.statusCode, 401, `${method} ${u}`)
  }
  assert.equal(await status(handler, WALLET, "/api/reminders/unsubscribe"), 404)
})

test("campaign API requests carry the stamp, the viewer address and the forwarded host; nothing else does", async () => {
  const handler = load(KEYS)
  const forged = { "x-campaign-origin-verify": "forged", "x-forwarded-host": "launch.zk.money", "x-forwarded-for": "1.2.3.4", cookie: "s=1" }
  for (const u of ["/api/auth/get-session", "/api/admission/verify", "/invite/bcdfghj"]) {
    const out = await handler(request(CAMPAIGN, u, CREDENTIAL, forged))
    assert.equal(out.uri, u)
    assert.equal(out.headers["x-campaign-origin-verify"].value, ORIGIN_SECRET, u)
    assert.equal(out.headers["x-campaign-viewer-ip"].value, "203.0.113.5", u)
    assert.equal(out.headers["x-forwarded-host"].value, CAMPAIGN, u)
    assert.equal(out.headers["x-forwarded-for"], undefined, u)
    assert.equal(out.headers.cookie.value, "s=1", u)
  }
  assert.equal((await handler(request(CAMPAIGN, "/", CREDENTIAL))).headers["x-campaign-origin-verify"], undefined)
  assert.equal((await handler(request(WALLET, "/svc/usage", CREDENTIAL))).headers["x-campaign-origin-verify"], undefined)
  // Without origin-secret the campaign API fails closed while the site still serves.
  const unstamped = load({ "preview-basic-auth": CREDENTIAL })
  assert.equal(await status(unstamped, CAMPAIGN, "/api/admission/verify"), 503)
  assert.equal(await uri(unstamped, CAMPAIGN, "/", CREDENTIAL), "/campaign/previews/launch-pr-812/index.html")
})

test("remembered login: the issued cookie stands in for the header on both apps", async () => {
  const handler = load(KEYS)
  for (const [host, path, rewritten] of [
    [WALLET, "/", "/previews/wallet-pr-812/index.html"],
    [CAMPAIGN, "/", "/campaign/previews/launch-pr-812/index.html"],
  ]) {
    const cookies = rememberedCookies(host, CREDENTIAL)
    assert.deepEqual(Object.keys(cookies), ["__Host-basic-auth"])
    assert.equal(await uri(handler, host, path, null, {}, cookies), rewritten)
  }
  assert.equal(await uri(handler, WALLET, "/svc/usage", null, {}, rememberedCookies(WALLET, CREDENTIAL)), "/svc/usage")
})

test("remembered login: a cookie from any other credential is refused, and the gate still never disarms", async () => {
  const handler = load(KEYS)
  const wrong = rememberedCookies(WALLET, "Basic d3Jvbmc6d3Jvbmc=")
  assert.equal(await status(handler, WALLET, "/", null, {}, wrong), 401)
  assert.equal(await status(handler, WALLET, "/", null, {}, { "__Host-basic-auth": { value: CREDENTIAL } }), 401)
  // Replacing the credential revokes what the old one minted.
  const rotated = load({ ...KEYS, "preview-basic-auth": "Basic bmV3Om5ldw==" })
  assert.equal(await status(rotated, WALLET, "/", null, {}, rememberedCookies(WALLET, CREDENTIAL)), 401)
  assert.equal(await status(load({}), WALLET, "/", null, {}, rememberedCookies(WALLET, CREDENTIAL)), 503)
})
