// node --test iac/modules/app-tier/modules/web-wallet/preview-host/function/viewer-request.test.mjs
import assert from "node:assert/strict"
import crypto from "node:crypto"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import vm from "node:vm"

const WALLET = "wallet-pr-812.preview.zk.money"
const CREDENTIAL = "Basic cHJldmlldzpwYXNz"
const ORIGIN_SECRET = "0123456789abcdef0123456789abcdef"
const KEYS = { "preview-basic-auth": CREDENTIAL, "origin-secret": ORIGIN_SECRET }
const PREFIX = "/previews/wallet-pr-812"

function load(keys, readError = null) {
  const source = readFileSync(new URL("./viewer-request.js", import.meta.url), "utf8")
    .replace("import cf from 'cloudfront';", "")
    .replace("import crypto from 'crypto';", "")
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
  for (const host of ["preview.zk.money", "pr-812.preview.zk.money", "launch-pr-812.preview.zk.money", "d123.cloudfront.net", undefined]) {
    assert.equal(await status(handler, host, "/", CREDENTIAL), 404, String(host))
    assert.equal(await status(handler, host, "/launch", CREDENTIAL), 404, String(host))
  }
})

test("the gate never disarms: missing, canonical-only or unreadable key is 503", async () => {
  for (const handler of [load({}), load({ "basic-auth": CREDENTIAL }), load(KEYS, new Error("KVS"))]) {
    assert.equal(await status(handler, WALLET, "/", CREDENTIAL), 503)
    assert.equal(await status(handler, WALLET, "/launch", CREDENTIAL), 503)
    assert.equal(await status(handler, WALLET, "/launch/api/auth/get-session", CREDENTIAL), 503)
  }
})

test("wallet paths: preview credential required, then the preview's own prefix", async () => {
  const handler = load(KEYS)
  for (const u of ["/", "/svc/usage", "/settings", "/launch", "/launch/queue", "/launch/api/auth/get-session"]) {
    const out = await handler(request(WALLET, u))
    assert.equal(out.statusCode, 401, u)
    assert.equal(out.headers["www-authenticate"].value, 'Basic realm="zk.money wallet"')
  }
  assert.equal(await uri(handler, WALLET, "/activity", CREDENTIAL), `${PREFIX}/index.html`)
  assert.equal(await uri(handler, WALLET, "/assets/nope", CREDENTIAL), `${PREFIX}/assets/nope`)
  assert.equal(await uri(handler, WALLET, "/svc/usage/events", CREDENTIAL), "/svc/usage/events")
  // The wallet's own /api is a wallet route, not the campaign's.
  assert.equal(await uri(handler, WALLET, "/api/admission/verify", CREDENTIAL), `${PREFIX}/index.html`)
})

test("the campaign's page and bundle come from the preview's launch/ subtree", async () => {
  const handler = load(KEYS)
  for (const [u, target] of [
    ["/launch", `${PREFIX}/launch/index.html`],
    ["/launch/", `${PREFIX}/launch/index.html`],
    ["/launch/queue", `${PREFIX}/launch/index.html`],
    ["/launch/og.png", `${PREFIX}/launch/og.png`],
    ["/launch/push-sw.js", `${PREFIX}/launch/push-sw.js`],
    ["/launch/assets/i.js", `${PREFIX}/launch/assets/i.js`],
    ["/launch/assets/noext", `${PREFIX}/launch/assets/noext`],
  ]) {
    assert.equal(await uri(handler, WALLET, u, CREDENTIAL), target, u)
  }
  assert.equal(await uri(handler, WALLET, "/launchpad", CREDENTIAL), `${PREFIX}/index.html`)
})

test("public paths: the link previews, the campaign's card and its admission check", async () => {
  const served = [
    ["/og.png", `${PREFIX}/og.png`],
    ["/link", `${PREFIX}/index.html`],
    ["/request", `${PREFIX}/index.html`],
    ["/launch/og.png", `${PREFIX}/launch/og.png`],
  ]
  // The exemption never reads the key, so it holds while a missing or unreadable key still 503s the rest.
  for (const handler of [load(KEYS), load({ "origin-secret": ORIGIN_SECRET }), load(KEYS, new Error("KVS"))]) {
    for (const [u, target] of served) {
      for (const method of ["GET", "HEAD"]) {
        const out = await handler(request(WALLET, u, undefined, {}, {}, method))
        assert.equal(out.uri, target, `${method} ${u}`)
        assert.equal(out.headers.authorization, undefined)
      }
    }
    assert.ok([401, 503].includes(await status(handler, WALLET, "/")))
    assert.ok([401, 503].includes(await status(handler, WALLET, "/launch")))
  }
  const handler = load(KEYS)
  for (const method of ["GET", "HEAD", "POST", "OPTIONS"]) {
    const out = await handler(request(WALLET, "/launch/api/admission/verify", undefined, {}, {}, method))
    assert.equal(out.uri, "/api/admission/verify", method)
    assert.equal(out.headers["x-campaign-origin-verify"].value, ORIGIN_SECRET)
  }
  for (const [u] of served) {
    for (const method of ["POST", "OPTIONS", "PUT", "PATCH", "DELETE"]) {
      assert.equal((await handler(request(WALLET, u, undefined, {}, {}, method))).statusCode, 401, `${method} ${u}`)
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
    "/og.png/",
    "/OG.png",
    "/assets/og.png",
    "/assets/app.js",
    "/svc/usage",
    "/%6Cink",
    "/launch",
    "/launch/OG.png",
    "/launch/assets/og.png",
    "/launch/api/admission",
    "/launch/api/admission/verify/",
    "/launch/api/og-images/og/alice.png",
    "/launch/invite/bcdfghj",
  ]) {
    assert.equal(await status(handler, WALLET, u), 401, u)
  }
  assert.equal(await uri(handler, WALLET, "/claim", CREDENTIAL), `${PREFIX}/index.html`)
})

test("campaign API requests carry the stamp, the viewer address and the forwarded host, with the prefix stripped; nothing else does", async () => {
  const handler = load(KEYS)
  const forged = { "x-campaign-origin-verify": "forged", "x-forwarded-host": "launch.zk.money", "x-forwarded-for": "1.2.3.4", cookie: "s=1" }
  for (const [u, target] of [
    ["/launch/api/auth/get-session", "/api/auth/get-session"],
    ["/launch/api/admission/verify", "/api/admission/verify"],
    ["/launch/invite/bcdfghj", "/invite/bcdfghj"],
    ["/launch/invite/@alice", "/invite/@alice"],
  ]) {
    const out = await handler(request(WALLET, u, CREDENTIAL, forged))
    assert.equal(out.statusCode, undefined, u)
    assert.equal(out.uri, target, u)
    assert.equal(out.headers["x-campaign-origin-verify"].value, ORIGIN_SECRET, u)
    assert.equal(out.headers["x-campaign-viewer-ip"].value, "203.0.113.5", u)
    assert.equal(out.headers["x-forwarded-host"].value, WALLET, u)
    assert.equal(out.headers["x-forwarded-for"], undefined, u)
    assert.equal(out.headers.cookie.value, "s=1", u)
  }
  for (const u of ["/", "/launch", "/launch/og.png", "/svc/usage", "/api/auth/get-session"]) {
    assert.equal((await handler(request(WALLET, u, CREDENTIAL, forged))).headers["x-campaign-origin-verify"].value, "forged", u)
  }
  // Without origin-secret the campaign API fails closed while both sites still serve.
  const unstamped = load({ "preview-basic-auth": CREDENTIAL })
  assert.equal(await status(unstamped, WALLET, "/launch/api/admission/verify"), 503)
  assert.equal(await status(unstamped, WALLET, "/launch/api/auth/get-session", CREDENTIAL), 503)
  assert.equal(await uri(unstamped, WALLET, "/launch", CREDENTIAL), `${PREFIX}/launch/index.html`)
  assert.equal(await uri(unstamped, WALLET, "/", CREDENTIAL), `${PREFIX}/index.html`)
})

test("remembered login: the issued cookie stands in for the header", async () => {
  const handler = load(KEYS)
  const cookies = rememberedCookies(WALLET, CREDENTIAL)
  assert.deepEqual(Object.keys(cookies), ["__Host-basic-auth"])
  assert.equal(await uri(handler, WALLET, "/", null, {}, cookies), `${PREFIX}/index.html`)
  assert.equal(await uri(handler, WALLET, "/launch", null, {}, cookies), `${PREFIX}/launch/index.html`)
  assert.equal(await uri(handler, WALLET, "/launch/api/invites/mine", null, {}, cookies), "/api/invites/mine")
  assert.equal(await uri(handler, WALLET, "/svc/usage", null, {}, cookies), "/svc/usage")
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
