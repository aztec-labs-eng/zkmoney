// The viewer-request function under node's test runner: the template rendered with a fixture
// hostname, the `cloudfront` module stubbed. Run from the repo root:
//   node --test iac/modules/app-tier/modules/web-wallet/function/viewer-request.test.mjs
import assert from "node:assert/strict"
import crypto from "node:crypto"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import vm from "node:vm"

const CANONICAL = "wallet.staging.zk.money"
const CREDENTIAL = "Basic dGVzdDpwYXNz"

const RP = "staging.zk.money"
const ASSET_LINKS = JSON.stringify([
  {
    relation: ["delegate_permission/common.get_login_creds"],
    target: { namespace: "android_app", package_name: "money.zk.android.poc", sha256_cert_fingerprints: ["AA:BB"] },
  },
])

/** Renders the function as Terraform would and returns its handler bound to a KVS with `keys`. */
function load(
  keys,
  canonical = CANONICAL,
  basicAuthRequired = true,
  readError = null,
  rp = "",
  assetLinks = "[]",
  apexLinks = false,
) {
  const source = readFileSync(new URL("./viewer-request.js", import.meta.url), "utf8")
    .replace("${wallet_hostname}", canonical)
    .replace("${basic_auth_required}", String(basicAuthRequired))
    .replace("${rp_hostname}", rp)
    // Terraform passes jsonencode(<json text>): a JS string literal.
    .replace("${asset_links}", JSON.stringify(assetLinks))
    .replace("${apex_links}", String(apexLinks))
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

/** The viewer-response function, which issues the cookie that remembers a header login. */
function loadResponse() {
  const source = readFileSync(new URL("./viewer-response.js", import.meta.url), "utf8").replace(
    "import crypto from 'crypto';",
    "",
  )
  const context = { crypto }
  vm.createContext(context)
  vm.runInContext(`${source}\nthis.handler = handler;`, context)
  return context.handler
}

const request = (host, uri, authorization, method = "GET", cookies = {}) => ({
  viewer: { ip: "203.0.113.7" },
  request: {
    uri,
    method,
    headers: {
      ...(host ? { host: { value: host } } : {}),
      ...(authorization ? { authorization: { value: authorization } } : {}),
    },
    cookies,
  },
})

/** The cookies a browser holds after `authorization` rode a successful request to `host`. */
function rememberedCookies(host, authorization, statusCode = 200) {
  const event = { ...request(host, "/", authorization), response: { statusCode, headers: {}, cookies: {} } }
  const issued = loadResponse()(event).cookies
  return Object.fromEntries(Object.entries(issued).map(([name, { value }]) => [name, { value }]))
}

test("required gate: a missing or unreadable credential fails closed", async () => {
  for (const [condition, handler] of [
    ["missing", load({})],
    ["unreadable", load({ "basic-auth": CREDENTIAL }, CANONICAL, true, new Error("KVS unavailable"))],
  ]) {
    for (const [host, uri] of [
      [CANONICAL, "/"],
      [CANONICAL, "/svc/usage"],
      ["wallet-pr-12.staging.zk.money", "/"],
      ["d123.cloudfront.net", "/"],
    ]) {
      const out = await handler(request(host, uri))
      assert.equal(out.statusCode, 503, `${condition}: ${host}${uri}`)
    }
  }
})

test("required gate: the valid credential passes", async () => {
  const handler = load({ "basic-auth": CREDENTIAL })
  assert.equal((await handler(request(CANONICAL, "/", CREDENTIAL))).uri, "/index.html")
  assert.equal((await handler(request(CANONICAL, "/svc/usage", CREDENTIAL))).uri, "/svc/usage")
})

test("gate on: pages and other service paths challenge without the credential", async () => {
  const handler = load({ "basic-auth": CREDENTIAL })
  for (const [host, uri] of [
    [CANONICAL, "/"],
    [CANONICAL, "/settings"],
    [CANONICAL, "/svc/usage"],
    ["wallet-pr-12.staging.zk.money", "/"],
    ["d123.cloudfront.net", "/"],
  ]) {
    const out = await handler(request(host, uri))
    assert.equal(out.statusCode, 401, `${host}${uri}`)
    assert.equal(out.headers["www-authenticate"].value, 'Basic realm="zk.money wallet"')
  }
})

test("explicit public mode: an absent credential passes on the canonical host and previews", async () => {
  const handler = load({}, CANONICAL, false)
  assert.equal((await handler(request(CANONICAL, "/"))).uri, "/index.html")
  assert.equal((await handler(request("d123.cloudfront.net", "/"))).uri, "/index.html")
  assert.equal(
    (await handler(request("wallet-pr-12.staging.zk.money", "/settings"))).uri,
    "/previews/wallet-pr-12/index.html",
  )
  assert.equal((await handler(request("wallet-pr-12.staging.zk.money", "/svc/usage"))).uri, "/svc/usage")
})

test("explicit public mode: an existing credential keeps the curtain armed", async () => {
  const handler = load({ "basic-auth": CREDENTIAL }, CANONICAL, false)
  assert.equal((await handler(request(CANONICAL, "/"))).statusCode, 401)
  assert.equal((await handler(request(CANONICAL, "/", CREDENTIAL))).uri, "/index.html")
})

test("explicit public mode: an unreadable credential still fails closed", async () => {
  const handler = load(
    { "basic-auth": CREDENTIAL },
    CANONICAL,
    false,
    new Error("KVS unavailable"),
  )
  assert.equal((await handler(request(CANONICAL, "/"))).statusCode, 503)
})

test("host routing and the SPA rewrite are unchanged", async () => {
  const handler = load({}, CANONICAL, false)
  assert.equal((await handler(request(CANONICAL, "/settings"))).uri, "/index.html")
  assert.equal((await handler(request(CANONICAL, "/assets/app.js"))).uri, "/assets/app.js")
  assert.equal((await handler(request(CANONICAL, "/assets/nope"))).uri, "/assets/nope")
  assert.equal((await handler(request(CANONICAL, "/svc/usage"))).uri, "/svc/usage")
  assert.equal(
    (await handler(request("wallet-pr-7.staging.zk.money", "/activity"))).uri,
    "/previews/wallet-pr-7/index.html",
  )
  assert.equal((await handler(request("d123.cloudfront.net", "/"))).uri, "/index.html")
  assert.equal((await handler(request("typo.staging.zk.money", "/"))).statusCode, 404)
  assert.equal((await handler(request(undefined, "/x.wasm"))).uri, "/x.wasm")
})

test("the bucket root is served on the exact wallet alias only", async () => {
  const handler = load({}, CANONICAL, false)
  assert.equal((await handler(request(CANONICAL, "/"))).uri, "/index.html")
  // A left-most label of "wallet" is not the alias: such a host must not mirror the root under the RP.
  for (const host of ["wallet.wallet.staging.zk.money", "wallet.zk.money", "wallet.preview.zk.money"]) {
    assert.equal((await handler(request(host, "/"))).statusCode, 404, host)
    assert.equal((await handler(request(host, "/svc/usage/events"))).statusCode, 404, host)
  }
})

test("RP host: only GET/HEAD /.well-known/assetlinks.json is served, without the credential", async () => {
  const handler = load({ "basic-auth": CREDENTIAL }, CANONICAL, true, null, RP, ASSET_LINKS)
  const get = await handler(request(RP, "/.well-known/assetlinks.json"))
  assert.equal(get.statusCode, 200)
  assert.equal(get.headers["content-type"].value, "application/json")
  assert.deepEqual(JSON.parse(get.body), JSON.parse(ASSET_LINKS))
  const head = await handler(request(RP, "/.well-known/assetlinks.json", undefined, "HEAD"))
  assert.equal(head.statusCode, 200)
  assert.equal(head.body, "")
  for (const [uri, method] of [
    ["/", "GET"],
    ["/index.html", "GET"],
    ["/svc/usage/events", "POST"],
    ["/.well-known/webauthn", "GET"],
    ["/.well-known/assetlinks.json", "POST"],
  ]) {
    assert.equal((await handler(request(RP, uri, CREDENTIAL, method))).statusCode, 404, `${method} ${uri}`)
  }
  // The wallet alias keeps its gate and never answers the asset links.
  assert.equal((await handler(request(CANONICAL, "/.well-known/assetlinks.json"))).statusCode, 401)
})

test("RP host: without Android apps the apex is not special", async () => {
  const handler = load({}, CANONICAL, false)
  assert.equal((await handler(request(RP, "/.well-known/assetlinks.json"))).statusCode, 404)
})

test("apex short links: /p, /r, /connect and /pay/<tag> redirect to the wallet's pages, without the credential", async () => {
  const handler = load({ "basic-auth": CREDENTIAL }, CANONICAL, true, null, RP, ASSET_LINKS, true)
  for (const [uri, page] of [
    ["/p", "/link"],
    ["/r", "/request"],
    ["/connect", "/connect"],
    ["/pay/river", "/pay/river"],
  ]) {
    for (const method of ["GET", "HEAD"]) {
      const res = await handler(request(RP, uri, undefined, method))
      assert.equal(res.statusCode, 302, `${method} ${uri}`)
      assert.equal(res.headers.location.value, `https://${CANONICAL}${page}`)
    }
  }
  assert.equal((await handler(request(RP, "/.well-known/assetlinks.json"))).statusCode, 200)
  for (const [uri, method] of [
    ["/", "GET"],
    ["/link", "GET"],
    ["/p/extra", "GET"],
    ["/pay/a/b", "GET"],
    ["/p", "POST"],
  ]) {
    assert.equal((await handler(request(RP, uri, CREDENTIAL, method))).statusCode, 404, `${method} ${uri}`)
  }
})

test("apex short links carry utm tags and nothing else", async () => {
  const handler = load({ "basic-auth": CREDENTIAL }, CANONICAL, true, null, RP, ASSET_LINKS, true)
  const event = request(RP, "/p")
  event.request.querystring = { utm_source: { value: "x-post" }, utm_campaign: { value: "oct" }, gclid: { value: "1" } }
  const res = await handler(event)
  assert.equal(res.headers.location.value, `https://${CANONICAL}/link?utm_source=x-post&utm_campaign=oct`)
})

test("apex short links: off, the apex redirects nothing", async () => {
  const handler = load({}, CANONICAL, false, null, RP, ASSET_LINKS)
  assert.equal((await handler(request(RP, "/p"))).statusCode, 404)
})

test("link previews: GET and HEAD of /og.png, /favicon.png, /link, /request and /pay/<tag> pass without the credential on hosts serving a wallet", async () => {
  const PREVIEW = "wallet-pr-12.staging.zk.money"
  const served = [
    ["/og.png", "/og.png"],
    ["/favicon.png", "/favicon.png"],
    ["/link", "/link.html"],
    ["/request", "/request.html"],
    ["/pay/river", "/pay.html"],
  ]
  // Gated, key missing, key unreadable: the exemption never reads
  // the credential, so the preview paths serve while every protected path still fails closed.
  for (const [condition, handler] of [
    ["armed", load({ "basic-auth": CREDENTIAL })],
    ["key missing", load({})],
    ["key unreadable", load({ "basic-auth": CREDENTIAL }, CANONICAL, true, new Error("KVS unavailable"))],
  ]) {
    for (const [path, target] of served) {
      for (const method of ["GET", "HEAD"]) {
        const canonical = await handler(request(CANONICAL, path, undefined, method))
        assert.equal(canonical.uri, target, `${condition}: ${method} ${path}`)
        assert.equal(canonical.headers.authorization, undefined)
        const preview = await handler(request(PREVIEW, path, undefined, method))
        assert.equal(preview.uri, `/previews/wallet-pr-12${target}`, `${condition}: preview ${method} ${path}`)
      }
    }
    for (const host of [CANONICAL, PREVIEW]) {
      assert.ok([401, 503].includes((await handler(request(host, "/"))).statusCode), `${condition}: ${host}/`)
    }
  }

  const handler = load({ "basic-auth": CREDENTIAL })
  // The method is part of the exemption.
  for (const [path] of served) {
    for (const method of ["POST", "OPTIONS", "PUT", "PATCH", "DELETE"]) {
      assert.equal((await handler(request(CANONICAL, path, undefined, method))).statusCode, 401, `${method} ${path}`)
      assert.equal((await handler(request(PREVIEW, path, undefined, method))).statusCode, 401, `preview ${method} ${path}`)
    }
  }
  // So is the host: only a host that serves a wallet, and the wallet alias is the exact one.
  for (const [path] of served) {
    for (const host of [
      "d123.cloudfront.net",
      "typo.staging.zk.money",
      "wallet.zk.money",
      "wallet.wallet.staging.zk.money",
      "wallet-pr.staging.zk.money",
      undefined,
    ]) {
      assert.equal((await handler(request(host, path))).statusCode, 401, `${host}${path}`)
    }
  }
  // And the path is exact: nothing under the three, no near match, and /claim keeps its gate.
  for (const path of [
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
    "/pay/river/",
    "/pay/river/x",
    "/pay.html",
    "/og.png/",
    "/OG.png",
    "/assets/og.png",
    "/favicon.png/",
    "/assets/favicon.png",
    "/assets/app.js",
    "/bridge.html",
    "/svc/usage",
    "/%6Cink",
  ]) {
    for (const host of [CANONICAL, PREVIEW]) {
      assert.equal((await handler(request(host, path))).statusCode, 401, `${host}${path}`)
    }
  }
  // The credential still opens everything.
  assert.equal((await handler(request(CANONICAL, "/claim", CREDENTIAL))).uri, "/index.html")
  // The link pages are what the credential opens too; nothing under them is a link page.
  for (const [host, prefix] of [[CANONICAL, ""], [PREVIEW, "/previews/wallet-pr-12"]]) {
    assert.equal((await handler(request(host, "/link", CREDENTIAL))).uri, `${prefix}/link.html`)
    assert.equal((await handler(request(host, "/request", CREDENTIAL))).uri, `${prefix}/request.html`)
    assert.equal((await handler(request(host, "/pay/river", CREDENTIAL))).uri, `${prefix}/pay.html`)
    for (const path of ["/link/", "/link/x", "/request/x", "/links", "/pay", "/pay/river/x"]) {
      assert.equal((await handler(request(host, path, CREDENTIAL))).uri, `${prefix}/index.html`, `${host}${path}`)
    }
    assert.equal((await handler(request(host, "/link.html", CREDENTIAL))).uri, `${prefix}/link.html`)
  }
})

test("metrics: only the two exact POST paths on the wallet alias bypass basic auth", async () => {
  for (const handler of [
    load({ "basic-auth": CREDENTIAL }),
    load({}),
    load({ "basic-auth": CREDENTIAL }, CANONICAL, true, new Error("KVS unavailable")),
  ]) {
    for (const path of ["/svc/usage/events", "/svc/usage/error-reports"]) {
      const out = await handler(request(CANONICAL, path, undefined, "POST"))
      assert.equal(out.uri, path)
      assert.equal(out.headers.authorization, undefined)
    }
    assert.ok([401, 503].includes((await handler(request(CANONICAL, "/"))).statusCode))
  }

  const handler = load({ "basic-auth": CREDENTIAL })
  for (const path of ["/svc/usage/events", "/svc/usage/error-reports"]) {
    for (const method of ["GET", "HEAD", "OPTIONS", "PUT", "PATCH", "DELETE"]) {
      assert.equal((await handler(request(CANONICAL, path, undefined, method))).statusCode, 401)
    }
    for (const host of [
      "wallet-pr-12.staging.zk.money",
      "d123.cloudfront.net",
      "typo.staging.zk.money",
      "wallet.zk.money",
      "wallet.wallet.staging.zk.money",
      undefined,
    ]) {
      assert.equal((await handler(request(host, path, undefined, "POST"))).statusCode, 401)
    }
  }
  for (const path of [
    "/",
    "/settings",
    "/assets/app.js",
    "/svc/usage",
    "/svc/usage/",
    "/svc/usage/events/",
    "/svc/usage/events/extra",
    "/svc/usage/error-reports/",
    "/svc/usage/paylink-events",
    "/svc/usage/feedback",
    "/svc/other/events",
    "/svc/usage/%65vents",
  ]) {
    assert.equal((await handler(request(CANONICAL, path, undefined, "POST"))).statusCode, 401, path)
  }
})

test("remembered login: the issued cookie passes the gate without the header", async () => {
  const issued = loadResponse()({
    ...request(CANONICAL, "/", CREDENTIAL),
    response: { statusCode: 200, headers: {}, cookies: {} },
  }).cookies
  assert.deepEqual(Object.keys(issued), ["__Host-basic-auth"])
  assert.match(issued["__Host-basic-auth"].value, /^[0-9a-f]{64}$/)
  assert.equal(
    issued["__Host-basic-auth"].attributes,
    "Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=31536000",
  )

  const handler = load({ "basic-auth": CREDENTIAL })
  const cookies = rememberedCookies(CANONICAL, CREDENTIAL)
  assert.equal((await handler(request(CANONICAL, "/", null, "GET", cookies))).uri, "/index.html")
  assert.equal((await handler(request(CANONICAL, "/svc/usage", null, "GET", cookies))).uri, "/svc/usage")
})

test("remembered login: only a cookie minted from the stored credential passes", async () => {
  const handler = load({ "basic-auth": CREDENTIAL })
  for (const cookies of [
    rememberedCookies(CANONICAL, "Basic d3Jvbmc6d3Jvbmc="),
    { "__Host-basic-auth": { value: "" } },
    { "__Host-basic-auth": { value: CREDENTIAL } },
  ]) {
    assert.equal((await handler(request(CANONICAL, "/", null, "GET", cookies))).statusCode, 401)
  }
  // Replacing the credential revokes what the old one minted; a fresh header login still passes.
  const rotated = load({ "basic-auth": "Basic bmV3Om5ldw==" })
  const stale = rememberedCookies(CANONICAL, CREDENTIAL)
  assert.equal((await rotated(request(CANONICAL, "/", null, "GET", stale))).statusCode, 401)
  assert.equal((await rotated(request(CANONICAL, "/", "Basic bmV3Om5ldw==", "GET", stale))).uri, "/index.html")
})

test("remembered login: the cookie neither arms nor disarms the curtain", async () => {
  const cookies = rememberedCookies(CANONICAL, CREDENTIAL)
  // Required and missing still fails closed; public mode without a key still serves everyone.
  assert.equal((await load({})(request(CANONICAL, "/", null, "GET", cookies))).statusCode, 503)
  const open = load({}, CANONICAL, false)
  assert.equal((await open(request(CANONICAL, "/"))).uri, "/index.html")
  assert.equal((await open(request(CANONICAL, "/", null, "GET", cookies))).uri, "/index.html")
})

test("remembered login: nothing is issued without basic credentials, on errors, or twice", () => {
  const respond = loadResponse()
  const response = (statusCode) => ({ statusCode, headers: {}, cookies: {} })
  assert.deepEqual(respond({ ...request(CANONICAL, "/"), response: response(200) }).cookies, {})
  assert.deepEqual(
    respond({ ...request(CANONICAL, "/", "Bearer abc"), response: response(200) }).cookies,
    {},
  )
  assert.deepEqual(respond({ ...request(CANONICAL, "/", CREDENTIAL), response: response(404) }).cookies, {})
  const cookies = rememberedCookies(CANONICAL, CREDENTIAL)
  const again = { ...request(CANONICAL, "/", CREDENTIAL, "GET", cookies), response: response(200) }
  assert.deepEqual(respond(again).cookies, {})
})
