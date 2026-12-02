// node --test iac/modules/app-tier/modules/web-wallet/preview-host/function/viewer-request.test.mjs
import assert from "node:assert/strict"
import crypto from "node:crypto"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import vm from "node:vm"

const WALLET = "wallet-pr-812.preview.zk.money"
const RP = "preview.zk.money"
const AASA = "/.well-known/apple-app-site-association"
const KEYBOARD = { webcredentials: { apps: ["YL5MS3Z639.keyboard-app.proto.zk.money"] } }
const CREDENTIAL = "Basic cHJldmlldzpwYXNz"
const KEYS = { "preview-basic-auth": CREDENTIAL }

// wellKnown as main.tf renders it: each path to a string holding its JSON document.
function load(keys, readError = null, basicAuthRequired = true, wellKnown = { [AASA]: JSON.stringify(KEYBOARD) }) {
  const source = readFileSync(new URL("./viewer-request.js", import.meta.url), "utf8")
    .replace("import cf from 'cloudfront';", "")
    .replace("import crypto from 'crypto';", "")
    .replace("${basic_auth_required}", String(basicAuthRequired))
    .replace("${rp_host}", RP)
    .replace("${well_known}", JSON.stringify(wellKnown))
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

test("the RP host answers the AASA as JSON to GET and HEAD, whatever the preview credential's state", async () => {
  for (const handler of [load(KEYS), load({}), load(KEYS, new Error("KVS"))]) {
    const get = await handler(request(RP, AASA))
    assert.equal(get.statusCode, 200)
    assert.equal(get.headers["content-type"].value, "application/json")
    assert.deepEqual(JSON.parse(get.body), KEYBOARD)
    const head = await handler(request(RP, AASA, undefined, {}, {}, "HEAD"))
    assert.equal(head.statusCode, 200)
    assert.equal(head.body, "")
  }
})

test("the RP host 404s every other path, and the AASA when no app is listed", async () => {
  const handler = load(KEYS)
  for (const u of ["/", "/index.html", "/svc/usage", "/.well-known/assetlinks.json", AASA + ".json", "/__proto__"]) {
    assert.equal(await status(handler, RP, u, CREDENTIAL), 404, u)
  }
  assert.equal(await status(load(KEYS, null, true, {}), RP, AASA), 404)
})

test("wallet hosts keep the AASA path behind the preview credential", async () => {
  const handler = load(KEYS)
  assert.equal(await status(handler, WALLET, AASA), 401)
  assert.equal(await uri(handler, WALLET, AASA, CREDENTIAL), "/previews/wallet-pr-812/index.html")
})

test("required mode: missing, canonical-only or unreadable key is 503", async () => {
  for (const handler of [load({}), load({ "basic-auth": CREDENTIAL }), load(KEYS, new Error("KVS"))]) {
    assert.equal(await status(handler, WALLET, "/", CREDENTIAL), 503)
  }
})

test("public mode opens wallet previews without the key but keeps failures closed", async () => {
  const publicHandler = load({}, null, false)
  assert.equal(await uri(publicHandler, WALLET, "/"), "/previews/wallet-pr-812/index.html")
  assert.equal(await status(load(KEYS, null, false), WALLET, "/"), 401)
  assert.equal(await status(load(KEYS, new Error("KVS"), false), WALLET, "/"), 503)
})

test("wallet hosts: preview credential required; API and invite paths do not exist", async () => {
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

test("wallet hosts: GET and HEAD of /og.png, the icons, the manifest, the startup images, /link, /request, /split and /pay/<tag> pass without the credential", async () => {
  const served = [
    ["/og.png", "/previews/wallet-pr-812/og.png"],
    ["/favicon.png", "/previews/wallet-pr-812/favicon.png"],
    ["/link", "/previews/wallet-pr-812/link.html"],
    ["/request", "/previews/wallet-pr-812/request.html"],
    ["/split", "/previews/wallet-pr-812/split.html"],
    ["/pay/alice", "/previews/wallet-pr-812/pay.html"],
    ["/manifest.webmanifest", "/previews/wallet-pr-812/manifest.webmanifest"],
    ["/apple-touch-icon.png", "/previews/wallet-pr-812/apple-touch-icon.png"],
    ["/icon-192.png", "/previews/wallet-pr-812/icon-192.png"],
    ["/icon-512.png", "/previews/wallet-pr-812/icon-512.png"],
    ["/startup/1206x2622.png", "/previews/wallet-pr-812/startup/1206x2622.png"],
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
    "/split/",
    "/split/x",
    "/split.html",
    "/pay",
    "/pay/",
    "/pay/alice/x",
    "/pay/alice.html",
    "/og.png/",
    "/OG.png",
    "/assets/og.png",
    "/manifest.json",
    "/icon-1024.png",
    "/startup/x.png",
    "/startup/1206x2622.png/",
    "/assets/app.js",
    "/svc/usage",
    "/%6Cink",
  ]) {
    assert.equal(await status(handler, WALLET, u), 401, u)
  }
  assert.equal(await uri(handler, WALLET, "/claim", CREDENTIAL), "/previews/wallet-pr-812/index.html")
  // Paths nested under link pages use the SPA fallback.
  assert.equal(await uri(handler, WALLET, "/link", CREDENTIAL), "/previews/wallet-pr-812/link.html")
  assert.equal(await uri(handler, WALLET, "/request", CREDENTIAL), "/previews/wallet-pr-812/request.html")
  assert.equal(await uri(handler, WALLET, "/split", CREDENTIAL), "/previews/wallet-pr-812/split.html")
  assert.equal(await uri(handler, WALLET, "/pay/alice", CREDENTIAL), "/previews/wallet-pr-812/pay.html")
  for (const u of ["/link/", "/link/x", "/request/x", "/split/x", "/links", "/pay/", "/pay/alice/x"]) {
    assert.equal(await uri(handler, WALLET, u, CREDENTIAL), "/previews/wallet-pr-812/index.html", u)
  }
  assert.equal(await uri(handler, WALLET, "/link.html", CREDENTIAL), "/previews/wallet-pr-812/link.html")
})

test("remembered login: the issued cookie stands in for the header", async () => {
  const handler = load(KEYS)
  const cookies = rememberedCookies(WALLET, CREDENTIAL)
  assert.deepEqual(Object.keys(cookies), ["__Host-basic-auth"])
  assert.equal(await uri(handler, WALLET, "/", null, {}, cookies), "/previews/wallet-pr-812/index.html")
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
