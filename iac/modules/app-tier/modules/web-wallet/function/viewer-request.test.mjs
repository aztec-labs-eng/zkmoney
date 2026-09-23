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

/** Renders the function as Terraform would and returns its handler bound to a KVS with `keys`. */
function load(keys, canonical = CANONICAL, basicAuthRequired = true, readError = null) {
  const source = readFileSync(new URL("./viewer-request.js", import.meta.url), "utf8")
    // The wallet alias is the canonical hostname; a tier with no campaign origin still has one.
    .replace("${wallet_hostname}", canonical || CANONICAL)
    .replace("${canonical_hostname}", canonical)
    .replace("${basic_auth_required}", String(basicAuthRequired))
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

test("gate on: /bridge.html passes without the credential on any host serving a wallet", async () => {
  const handler = load({ "basic-auth": CREDENTIAL })
  const canonical = await handler(request(CANONICAL, "/bridge.html"))
  assert.equal(canonical.uri, "/bridge.html")
  // A preview is framed by its own campaign preview and needs the same exemption, still routed
  // into its own prefix.
  const preview = await handler(request("wallet-pr-12.staging.zk.money", "/bridge.html"))
  assert.equal(preview.uri, "/previews/wallet-pr-12/bridge.html")
  // Nothing else: a host that serves no wallet has no bridge to exempt.
  for (const host of ["d123.cloudfront.net", "typo.staging.zk.money"]) {
    assert.equal((await handler(request(host, "/bridge.html"))).statusCode, 401, host)
  }
  // The exemption is the path, not the host: everything else on a preview still needs the credential.
  assert.equal((await handler(request("wallet-pr-12.staging.zk.money", "/"))).statusCode, 401)
})

test("no campaign origin: the bridge remains gated", async () => {
  const handler = load({ "basic-auth": CREDENTIAL }, "")
  assert.equal((await handler(request(CANONICAL, "/bridge.html"))).statusCode, 401)
  // Previews are exempt because a campaign frames them, so no campaign means no exemption there.
  assert.equal(
    (await handler(request("wallet-pr-12.staging.zk.money", "/bridge.html"))).statusCode,
    401,
  )
})

test("explicit public mode: an absent credential passes on the canonical host only", async () => {
  const handler = load({}, CANONICAL, false)
  assert.equal((await handler(request(CANONICAL, "/bridge.html"))).uri, "/bridge.html")
  assert.equal((await handler(request(CANONICAL, "/"))).uri, "/index.html")
  assert.equal((await handler(request("d123.cloudfront.net", "/"))).uri, "/index.html")
  // Previews have no disarm path: with neither key present they fail closed, /svc/* included.
  for (const uri of ["/", "/settings", "/svc/usage"]) {
    const out = await handler(request("wallet-pr-12.staging.zk.money", uri))
    assert.equal(out.statusCode, 503, uri)
  }
})

test("preview key: previews gate on preview-basic-auth whatever the canonical state", async () => {
  const PREVIEW_CREDENTIAL = "Basic cHJldmlldzpwYXNz"
  // Public launch done — canonical key deleted, previews still challenge on their own key.
  const launched = load({ "preview-basic-auth": PREVIEW_CREDENTIAL }, CANONICAL, false)
  assert.equal((await launched(request(CANONICAL, "/"))).uri, "/index.html")
  const challenged = await launched(request("wallet-pr-12.staging.zk.money", "/"))
  assert.equal(challenged.statusCode, 401)
  assert.equal(
    (await launched(request("wallet-pr-12.staging.zk.money", "/", PREVIEW_CREDENTIAL))).uri,
    "/previews/wallet-pr-12/index.html",
  )
  // Both keys present: the preview key wins outright, the canonical credential is refused there.
  const both = load({ "basic-auth": CREDENTIAL, "preview-basic-auth": PREVIEW_CREDENTIAL })
  assert.equal((await both(request("wallet-pr-12.staging.zk.money", "/", CREDENTIAL))).statusCode, 401)
  assert.equal(
    (await both(request("wallet-pr-12.staging.zk.money", "/", PREVIEW_CREDENTIAL))).uri,
    "/previews/wallet-pr-12/index.html",
  )
  assert.equal((await both(request(CANONICAL, "/", PREVIEW_CREDENTIAL))).statusCode, 401)
  assert.equal((await both(request(CANONICAL, "/", CREDENTIAL))).uri, "/index.html")
  // Only the canonical key seeded (today's staging): previews keep accepting it, so nothing
  // breaks before the preview key exists.
  const legacy = load({ "basic-auth": CREDENTIAL })
  assert.equal(
    (await legacy(request("wallet-pr-12.staging.zk.money", "/", CREDENTIAL))).uri,
    "/previews/wallet-pr-12/index.html",
  )
  // An unreadable preview key fails closed rather than falling back.
  const unreadable = load(
    { "basic-auth": CREDENTIAL, "preview-basic-auth": PREVIEW_CREDENTIAL },
    CANONICAL,
    true,
    new Error("KVS unavailable"),
  )
  assert.equal((await unreadable(request("wallet-pr-12.staging.zk.money", "/", CREDENTIAL))).statusCode, 503)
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
  // Public canonical host; the preview key is the only one seeded, so preview requests carry it.
  const handler = load({ "preview-basic-auth": CREDENTIAL }, CANONICAL, false)
  assert.equal((await handler(request(CANONICAL, "/settings"))).uri, "/index.html")
  assert.equal((await handler(request(CANONICAL, "/assets/app.js"))).uri, "/assets/app.js")
  assert.equal((await handler(request(CANONICAL, "/assets/nope"))).uri, "/assets/nope")
  assert.equal((await handler(request(CANONICAL, "/svc/usage"))).uri, "/svc/usage")
  assert.equal(
    (await handler(request("wallet-pr-7.staging.zk.money", "/activity", CREDENTIAL))).uri,
    "/previews/wallet-pr-7/index.html",
  )
  assert.equal((await handler(request("d123.cloudfront.net", "/"))).uri, "/index.html")
  assert.equal((await handler(request("typo.staging.zk.money", "/"))).statusCode, 404)
  assert.equal((await handler(request(undefined, "/x.wasm"))).uri, "/x.wasm")
})

test("the bucket root is served on the exact wallet alias only", async () => {
  const handler = load({ "preview-basic-auth": CREDENTIAL }, CANONICAL, false)
  assert.equal((await handler(request(CANONICAL, "/"))).uri, "/index.html")
  // A left-most label of "wallet" is not the alias: such a host must not mirror the root under the RP.
  for (const host of ["wallet.wallet.staging.zk.money", "wallet.zk.money", "wallet.preview.zk.money"]) {
    assert.equal((await handler(request(host, "/", CREDENTIAL))).statusCode, 404, host)
    assert.equal((await handler(request(host, "/svc/usage/events", CREDENTIAL))).statusCode, 404, host)
  }
})

test("link previews: GET and HEAD of /og.png, /link and /request pass without the credential on hosts serving a wallet", async () => {
  const PREVIEW = "wallet-pr-12.staging.zk.money"
  const served = [
    ["/og.png", "/og.png"],
    ["/link", "/index.html"],
    ["/request", "/index.html"],
  ]
  // Gated, gated with no campaign origin, key missing, key unreadable: the exemption never reads
  // the credential, so the preview paths serve while every protected path still fails closed.
  for (const [condition, handler] of [
    ["armed", load({ "basic-auth": CREDENTIAL })],
    ["no campaign origin", load({ "basic-auth": CREDENTIAL }, "")],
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
    "/og.png/",
    "/OG.png",
    "/assets/og.png",
    "/assets/app.js",
    "/bridge.html.bak",
    "/svc/usage",
    "/%6Cink",
  ]) {
    for (const host of [CANONICAL, PREVIEW]) {
      assert.equal((await handler(request(host, path))).statusCode, 401, `${host}${path}`)
    }
  }
  // The credential still opens everything, and a preview key gates a preview's public paths no more
  // than the canonical key does.
  assert.equal((await handler(request(CANONICAL, "/claim", CREDENTIAL))).uri, "/index.html")
  const previewKeyed = load({ "preview-basic-auth": "Basic cHJldmlldzpwYXNz" }, CANONICAL, false)
  assert.equal((await previewKeyed(request(PREVIEW, "/link"))).uri, "/previews/wallet-pr-12/index.html")
  assert.equal((await previewKeyed(request(PREVIEW, "/og.png"))).uri, "/previews/wallet-pr-12/og.png")
  assert.equal((await previewKeyed(request(PREVIEW, "/claim"))).statusCode, 401)
})

test("metrics: only the two exact POST paths on the wallet alias bypass basic auth", async () => {
  for (const handler of [
    load({ "basic-auth": CREDENTIAL }),
    load({ "basic-auth": CREDENTIAL }, ""),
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
  // Previews answer to their own key: a cookie minted from the canonical credential is refused.
  const both = load({ "basic-auth": CREDENTIAL, "preview-basic-auth": "Basic cHJldmlldzpwYXNz" })
  const preview = request("wallet-pr-12.staging.zk.money", "/", null, "GET", cookies)
  assert.equal((await both(preview)).statusCode, 401)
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
