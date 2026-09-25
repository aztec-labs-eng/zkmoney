// The viewer-request function under node's test runner: the template rendered with a fixture
// hostname, the `cloudfront` module stubbed. Run from the repo root:
//   node --test iac/modules/app-tier/modules/web-wallet/function/viewer-request.test.mjs
import assert from "node:assert/strict"
import crypto from "node:crypto"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import vm from "node:vm"

const CANONICAL = "wallet.staging.zk.money"
const PREVIEW = "wallet-pr-12.staging.zk.money"
const CREDENTIAL = "Basic dGVzdDpwYXNz"
const ORIGIN_SECRET = "0123456789abcdef0123456789abcdef"
const VIEWER_IP = "203.0.113.5"

/** Renders the function as Terraform would and returns its handler bound to a KVS with `keys`. */
function load(keys, { basicAuthRequired = true, campaign = true, readError = null } = {}) {
  const source = readFileSync(new URL("./viewer-request.js", import.meta.url), "utf8")
    .replace("${wallet_hostname}", CANONICAL)
    .replace("${basic_auth_required}", String(basicAuthRequired))
    .replace("${campaign_enabled}", String(campaign))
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

const request = (host, uri, authorization, method = "GET", cookies = {}, extra = {}) => ({
  viewer: { ip: VIEWER_IP },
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
function rememberedCookies(host, authorization, statusCode = 200) {
  const event = { ...request(host, "/", authorization), response: { statusCode, headers: {}, cookies: {} } }
  const issued = loadResponse()(event).cookies
  return Object.fromEntries(Object.entries(issued).map(([name, { value }]) => [name, { value }]))
}

const ALL_KEYS = { "basic-auth": CREDENTIAL, "campaign-origin-secret": ORIGIN_SECRET }

test("required gate: a missing or unreadable credential fails closed", async () => {
  for (const [condition, handler] of [
    ["missing", load({})],
    ["unreadable", load(ALL_KEYS, { readError: new Error("KVS unavailable") })],
  ]) {
    for (const [host, uri] of [
      [CANONICAL, "/"],
      [CANONICAL, "/svc/usage"],
      [CANONICAL, "/launch"],
      [CANONICAL, "/launch/api/auth/get-session"],
      [PREVIEW, "/"],
      ["d123.cloudfront.net", "/"],
    ]) {
      const out = await handler(request(host, uri))
      assert.equal(out.statusCode, 503, `${condition}: ${host}${uri}`)
    }
  }
})

test("required gate: the valid credential passes", async () => {
  const handler = load(ALL_KEYS)
  assert.equal((await handler(request(CANONICAL, "/", CREDENTIAL))).uri, "/index.html")
  assert.equal((await handler(request(CANONICAL, "/svc/usage", CREDENTIAL))).uri, "/svc/usage")
  assert.equal((await handler(request(CANONICAL, "/launch", CREDENTIAL))).uri, "/launch/index.html")
})

test("gate on: pages and other service paths challenge without the credential", async () => {
  const handler = load(ALL_KEYS)
  for (const [host, uri] of [
    [CANONICAL, "/"],
    [CANONICAL, "/settings"],
    [CANONICAL, "/svc/usage"],
    [CANONICAL, "/launch"],
    [CANONICAL, "/launch/"],
    [CANONICAL, "/launch/assets/index-abc.js"],
    [CANONICAL, "/launch/api/auth/get-session"],
    [CANONICAL, "/launch/invite/k7mv2xq"],
    [PREVIEW, "/"],
    [PREVIEW, "/launch"],
    ["d123.cloudfront.net", "/"],
  ]) {
    const out = await handler(request(host, uri))
    assert.equal(out.statusCode, 401, `${host}${uri}`)
    assert.equal(out.headers["www-authenticate"].value, 'Basic realm="zk.money wallet"')
  }
})

test("explicit public mode: an absent credential passes on the canonical host only", async () => {
  const handler = load({ "campaign-origin-secret": ORIGIN_SECRET }, { basicAuthRequired: false })
  assert.equal((await handler(request(CANONICAL, "/"))).uri, "/index.html")
  assert.equal((await handler(request(CANONICAL, "/launch"))).uri, "/launch/index.html")
  assert.equal((await handler(request("d123.cloudfront.net", "/"))).uri, "/index.html")
  // Previews have no disarm path: with neither key present they fail closed, /svc/* included.
  for (const uri of ["/", "/settings", "/svc/usage", "/launch"]) {
    const out = await handler(request(PREVIEW, uri))
    assert.equal(out.statusCode, 503, uri)
  }
})

test("preview key: previews gate on preview-basic-auth whatever the canonical state", async () => {
  const PREVIEW_CREDENTIAL = "Basic cHJldmlldzpwYXNz"
  // Public launch done — canonical key deleted, previews still challenge on their own key.
  const launched = load({ "preview-basic-auth": PREVIEW_CREDENTIAL }, { basicAuthRequired: false })
  assert.equal((await launched(request(CANONICAL, "/"))).uri, "/index.html")
  const challenged = await launched(request(PREVIEW, "/"))
  assert.equal(challenged.statusCode, 401)
  assert.equal(
    (await launched(request(PREVIEW, "/", PREVIEW_CREDENTIAL))).uri,
    "/previews/wallet-pr-12/index.html",
  )
  // Both keys present: the preview key wins outright, the canonical credential is refused there.
  const both = load({ "basic-auth": CREDENTIAL, "preview-basic-auth": PREVIEW_CREDENTIAL })
  assert.equal((await both(request(PREVIEW, "/", CREDENTIAL))).statusCode, 401)
  assert.equal(
    (await both(request(PREVIEW, "/", PREVIEW_CREDENTIAL))).uri,
    "/previews/wallet-pr-12/index.html",
  )
  assert.equal((await both(request(CANONICAL, "/", PREVIEW_CREDENTIAL))).statusCode, 401)
  assert.equal((await both(request(CANONICAL, "/", CREDENTIAL))).uri, "/index.html")
  // Only the canonical key seeded (today's staging): previews keep accepting it, so nothing
  // breaks before the preview key exists.
  const legacy = load({ "basic-auth": CREDENTIAL })
  assert.equal(
    (await legacy(request(PREVIEW, "/", CREDENTIAL))).uri,
    "/previews/wallet-pr-12/index.html",
  )
  // An unreadable preview key fails closed rather than falling back.
  const unreadable = load(
    { "basic-auth": CREDENTIAL, "preview-basic-auth": PREVIEW_CREDENTIAL },
    { readError: new Error("KVS unavailable") },
  )
  assert.equal((await unreadable(request(PREVIEW, "/", CREDENTIAL))).statusCode, 503)
})

test("explicit public mode: an existing credential keeps the curtain armed", async () => {
  const handler = load({ "basic-auth": CREDENTIAL }, { basicAuthRequired: false })
  assert.equal((await handler(request(CANONICAL, "/"))).statusCode, 401)
  assert.equal((await handler(request(CANONICAL, "/", CREDENTIAL))).uri, "/index.html")
})

test("explicit public mode: an unreadable credential still fails closed", async () => {
  const handler = load(
    { "basic-auth": CREDENTIAL },
    { basicAuthRequired: false, readError: new Error("KVS unavailable") },
  )
  assert.equal((await handler(request(CANONICAL, "/"))).statusCode, 503)
})

test("host routing and the SPA rewrite are unchanged", async () => {
  // Public canonical host; the preview key is the only one seeded, so preview requests carry it.
  const handler = load({ "preview-basic-auth": CREDENTIAL }, { basicAuthRequired: false })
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
  const handler = load({ "preview-basic-auth": CREDENTIAL }, { basicAuthRequired: false })
  assert.equal((await handler(request(CANONICAL, "/"))).uri, "/index.html")
  // A left-most label of "wallet" is not the alias: such a host must not mirror the root under the RP.
  for (const host of ["wallet.wallet.staging.zk.money", "wallet.zk.money", "wallet.preview.zk.money"]) {
    assert.equal((await handler(request(host, "/", CREDENTIAL))).statusCode, 404, host)
    assert.equal((await handler(request(host, "/svc/usage/events", CREDENTIAL))).statusCode, 404, host)
    assert.equal((await handler(request(host, "/launch", CREDENTIAL))).statusCode, 404, host)
    assert.equal((await handler(request(host, "/launch/api/admission/verify", CREDENTIAL, "POST"))).statusCode, 404, host)
  }
})

test("the campaign: its page and bundle come from the launch/ subtree of the host's own prefix", async () => {
  const handler = load({ "preview-basic-auth": CREDENTIAL }, { basicAuthRequired: false })
  for (const [uri, target] of [
    ["/launch", "/launch/index.html"],
    ["/launch/", "/launch/index.html"],
    ["/launch/?invite=k7mv2xq", "/launch/index.html"],
    ["/launch/queue", "/launch/index.html"],
    ["/launch/index.html", "/launch/index.html"],
    ["/launch/og.png", "/launch/og.png"],
    ["/launch/push-sw.js", "/launch/push-sw.js"],
    ["/launch/assets/index-abc.js", "/launch/assets/index-abc.js"],
    ["/launch/assets/noext", "/launch/assets/noext"],
    ["/launch/eligibility/0xabc.bin", "/launch/eligibility/0xabc.bin"],
  ]) {
    assert.equal((await handler(request(CANONICAL, uri))).uri, target, uri)
    assert.equal((await handler(request(PREVIEW, uri, CREDENTIAL))).uri, `/previews/wallet-pr-12${target}`, `preview ${uri}`)
    assert.equal((await handler(request("d123.cloudfront.net", uri))).uri, target, `cloudfront ${uri}`)
  }
  // A path that merely starts with the prefix is the wallet's.
  assert.equal((await handler(request(CANONICAL, "/launchpad"))).uri, "/index.html")
  assert.equal((await handler(request(CANONICAL, "/launch.html"))).uri, "/launch.html")
})

test("the campaign API: stamped, the viewer pinned, the prefix stripped, on every host that serves it", async () => {
  const handler = load(ALL_KEYS)
  const forged = {
    "x-campaign-origin-verify": "forged",
    "x-forwarded-host": "evil.example",
    "x-forwarded-for": "198.51.100.1",
    "x-vercel-ip-country": "XX",
    "x-vercel-ip-city": "Nowhere",
    "accept-language": "en-GB",
    cookie: "session=abc",
  }
  for (const [host, uri, target, method] of [
    [CANONICAL, "/launch/api/auth/get-session", "/api/auth/get-session", "GET"],
    [CANONICAL, "/launch/api/auth/siwe/verify", "/api/auth/siwe/verify", "POST"],
    [CANONICAL, "/launch/invite/k7mv2xq", "/invite/k7mv2xq", "GET"],
    [PREVIEW, "/launch/api/auth/get-session", "/api/auth/get-session", "GET"],
    [PREVIEW, "/launch/invite/@alice", "/invite/@alice", "GET"],
  ]) {
    const out = await handler(request(host, uri, CREDENTIAL, method, {}, forged))
    assert.equal(out.statusCode, undefined, `${host}${uri}`)
    assert.equal(out.uri, target, `${host}${uri}`)
    assert.equal(out.headers["x-campaign-origin-verify"].value, ORIGIN_SECRET, `${host}${uri}`)
    assert.equal(out.headers["x-campaign-viewer-ip"].value, VIEWER_IP, `${host}${uri}`)
    assert.equal(out.headers["x-forwarded-host"].value, host, `${host}${uri}`)
    assert.equal(out.headers["x-forwarded-for"], undefined)
    assert.equal(out.headers["x-vercel-ip-country"], undefined)
    assert.equal(out.headers["x-vercel-ip-city"], undefined)
    assert.equal(out.headers.authorization.value, CREDENTIAL)
    assert.equal(out.headers["accept-language"].value, "en-GB")
    assert.equal(out.headers.cookie.value, "session=abc")
  }
  // Nothing else is stamped, and a forged stamp on a static path rides through untouched.
  for (const uri of ["/", "/launch", "/launch/og.png", "/svc/usage", "/api/auth/get-session"]) {
    const out = await handler(request(CANONICAL, uri, CREDENTIAL, "GET", {}, forged))
    assert.equal(out.headers["x-campaign-origin-verify"].value, "forged", uri)
    assert.equal(out.headers["x-campaign-viewer-ip"], undefined, uri)
  }
  // The wallet's own /api is not the campaign's: it is a wallet route like any other.
  assert.equal((await handler(request(CANONICAL, "/api/auth/get-session", CREDENTIAL))).uri, "/index.html")
})

test("the campaign API fails closed without the origin secret; the site still serves", async () => {
  for (const handler of [
    load({ "basic-auth": CREDENTIAL }),
    load({ "basic-auth": CREDENTIAL, "campaign-origin-secret": "" }),
    load({ "campaign-origin-secret": ORIGIN_SECRET }, { basicAuthRequired: false, readError: new Error("KVS unavailable") }),
  ]) {
    for (const uri of ["/launch/api/auth/get-session", "/launch/invite/k7mv2xq", "/launch/api/admission/verify"]) {
      assert.equal((await handler(request(CANONICAL, uri, CREDENTIAL, "POST"))).statusCode, 503, uri)
    }
  }
  const handler = load({ "basic-auth": CREDENTIAL })
  assert.equal((await handler(request(CANONICAL, "/launch", CREDENTIAL))).uri, "/launch/index.html")
})

test("no campaign: /launch is an ordinary wallet path", async () => {
  const handler = load(ALL_KEYS, { campaign: false })
  assert.equal((await handler(request(CANONICAL, "/launch", CREDENTIAL))).uri, "/index.html")
  assert.equal((await handler(request(CANONICAL, "/launch/api/auth/get-session", CREDENTIAL))).uri, "/index.html")
  assert.equal((await handler(request(CANONICAL, "/launch/og.png"))).statusCode, 401)
  assert.equal((await handler(request(CANONICAL, "/launch/api/admission/verify", undefined, "POST"))).statusCode, 401)
})

test("the campaign's public paths: the card for crawlers, the admission check for the desktop wallet", async () => {
  // The exemptions never read the credential, so they hold while a missing or unreadable key still
  // fails the rest closed; the stamp is still needed for the admission check.
  for (const [condition, handler] of [
    ["armed", load(ALL_KEYS)],
    ["key missing", load({ "campaign-origin-secret": ORIGIN_SECRET })],
  ]) {
    for (const host of [CANONICAL, PREVIEW]) {
      const prefix = host === PREVIEW ? "/previews/wallet-pr-12" : ""
      for (const method of ["GET", "HEAD"]) {
        const card = await handler(request(host, "/launch/og.png", undefined, method))
        assert.equal(card.uri, `${prefix}/launch/og.png`, `${condition}: ${host} ${method}`)
      }
      for (const method of ["GET", "HEAD", "POST", "OPTIONS"]) {
        const verify = await handler(request(host, "/launch/api/admission/verify", undefined, method))
        assert.equal(verify.uri, "/api/admission/verify", `${condition}: ${host} ${method}`)
        assert.equal(verify.headers["x-campaign-origin-verify"].value, ORIGIN_SECRET)
      }
      assert.ok([401, 503].includes((await handler(request(host, "/launch"))).statusCode), `${condition}: ${host}`)
    }
  }
  const handler = load(ALL_KEYS)
  // The card's exemption is GET/HEAD; the check's path is exact; neither reaches a host that serves no wallet.
  for (const method of ["POST", "OPTIONS", "PUT", "PATCH", "DELETE"]) {
    assert.equal((await handler(request(CANONICAL, "/launch/og.png", undefined, method))).statusCode, 401, method)
  }
  for (const uri of ["/launch/api/admission", "/launch/api/admission/verify/", "/launch/api/admission/verify/x", "/launch/api/og-images/og/alice.png", "/launch/OG.png", "/launch/assets/og.png"]) {
    assert.equal((await handler(request(CANONICAL, uri, undefined, "POST"))).statusCode, 401, uri)
  }
  for (const host of ["d123.cloudfront.net", "typo.staging.zk.money", "wallet.zk.money", undefined]) {
    assert.equal((await handler(request(host, "/launch/og.png"))).statusCode, 401, `${host}`)
    assert.equal((await handler(request(host, "/launch/api/admission/verify", undefined, "POST"))).statusCode, 401, `${host}`)
  }
})

test("link previews: GET and HEAD of /og.png, /link and /request pass without the credential on hosts serving a wallet", async () => {
  const served = [
    ["/og.png", "/og.png"],
    ["/link", "/index.html"],
    ["/request", "/index.html"],
  ]
  // Gated, key missing, key unreadable: the exemption never reads the credential, so the preview
  // paths serve while every protected path still fails closed.
  for (const [condition, handler] of [
    ["armed", load({ "basic-auth": CREDENTIAL })],
    ["key missing", load({})],
    ["key unreadable", load({ "basic-auth": CREDENTIAL }, { readError: new Error("KVS unavailable") })],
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
  const previewKeyed = load({ "preview-basic-auth": "Basic cHJldmlldzpwYXNz" }, { basicAuthRequired: false })
  assert.equal((await previewKeyed(request(PREVIEW, "/link"))).uri, "/previews/wallet-pr-12/index.html")
  assert.equal((await previewKeyed(request(PREVIEW, "/og.png"))).uri, "/previews/wallet-pr-12/og.png")
  assert.equal((await previewKeyed(request(PREVIEW, "/claim"))).statusCode, 401)
})

test("metrics: only the two exact POST paths on the wallet alias bypass basic auth", async () => {
  for (const handler of [
    load({ "basic-auth": CREDENTIAL }),
    load({}),
    load({ "basic-auth": CREDENTIAL }, { readError: new Error("KVS unavailable") }),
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
      PREVIEW,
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

  const handler = load(ALL_KEYS)
  const cookies = rememberedCookies(CANONICAL, CREDENTIAL)
  assert.equal((await handler(request(CANONICAL, "/", null, "GET", cookies))).uri, "/index.html")
  assert.equal((await handler(request(CANONICAL, "/svc/usage", null, "GET", cookies))).uri, "/svc/usage")
  assert.equal((await handler(request(CANONICAL, "/launch", null, "GET", cookies))).uri, "/launch/index.html")
  assert.equal((await handler(request(CANONICAL, "/launch/api/invites/mine", null, "GET", cookies))).uri, "/api/invites/mine")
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
  const open = load({}, { basicAuthRequired: false })
  assert.equal((await open(request(CANONICAL, "/"))).uri, "/index.html")
  assert.equal((await open(request(CANONICAL, "/", null, "GET", cookies))).uri, "/index.html")
  // Previews answer to their own key: a cookie minted from the canonical credential is refused.
  const both = load({ "basic-auth": CREDENTIAL, "preview-basic-auth": "Basic cHJldmlldzpwYXNz" })
  const preview = request(PREVIEW, "/", null, "GET", cookies)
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
