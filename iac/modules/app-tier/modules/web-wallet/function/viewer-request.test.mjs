// The viewer-request function under node's test runner: the template rendered with a fixture
// hostname, the `cloudfront` module stubbed. Run from the repo root:
//   node --test iac/modules/app-tier/modules/web-wallet/function/viewer-request.test.mjs
import assert from "node:assert/strict"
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
  const context = {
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

const request = (host, uri, authorization, method = "GET") => ({
  request: {
    uri,
    method,
    headers: {
      ...(host ? { host: { value: host } } : {}),
      ...(authorization ? { authorization: { value: authorization } } : {}),
    },
  },
})

test("required gate: a missing or unreadable credential fails closed", async () => {
  for (const [condition, handler] of [
    ["missing", load({})],
    [
      "unreadable",
      load({ "basic-auth": CREDENTIAL }, CANONICAL, true, new Error("KVS unavailable")),
    ],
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
  assert.equal(
    (await both(request("wallet-pr-12.staging.zk.money", "/", CREDENTIAL))).statusCode,
    401,
  )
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
  assert.equal(
    (await unreadable(request("wallet-pr-12.staging.zk.money", "/", CREDENTIAL))).statusCode,
    503,
  )
})

test("explicit public mode: an existing credential keeps the curtain armed", async () => {
  const handler = load({ "basic-auth": CREDENTIAL }, CANONICAL, false)
  assert.equal((await handler(request(CANONICAL, "/"))).statusCode, 401)
  assert.equal((await handler(request(CANONICAL, "/", CREDENTIAL))).uri, "/index.html")
})

test("explicit public mode: an unreadable credential still fails closed", async () => {
  const handler = load({ "basic-auth": CREDENTIAL }, CANONICAL, false, new Error("KVS unavailable"))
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
  for (const host of [
    "wallet.wallet.staging.zk.money",
    "wallet.zk.money",
    "wallet.preview.zk.money",
  ]) {
    assert.equal((await handler(request(host, "/", CREDENTIAL))).statusCode, 404, host)
    assert.equal(
      (await handler(request(host, "/svc/usage/events", CREDENTIAL))).statusCode,
      404,
      host,
    )
  }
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

test("generation hosts use a persistent prefix and retain the preview credential gate", async () => {
  const host = "wallet-gen-fresh.staging.zk.money"
  const handler = load({ "preview-basic-auth": CREDENTIAL }, CANONICAL, false)
  assert.equal((await handler(request(host, "/"))).statusCode, 401)
  assert.equal(
    (await handler(request(host, "/", CREDENTIAL))).uri,
    "/generations/wallet-gen-fresh/index.html",
  )
  assert.equal(
    (await handler(request(host, "/assets/app.js", CREDENTIAL))).uri,
    "/generations/wallet-gen-fresh/assets/app.js",
  )
  assert.equal((await handler(request(host, "/svc/usage", CREDENTIAL))).uri, "/svc/usage")
  assert.equal((await load({}, CANONICAL, false)(request(host, "/"))).statusCode, 503)
  assert.equal((await handler(request(CANONICAL, "/", CREDENTIAL))).uri, "/index.html")
  assert.equal(
    (await handler(request("wallet-pr-12.staging.zk.money", "/", CREDENTIAL))).uri,
    "/previews/wallet-pr-12/index.html",
  )
})

test("only a generation build stamp is readable without the site credential", async () => {
  const handler = load({}, CANONICAL, false)
  const host = "wallet-gen-fresh.staging.zk.money"
  assert.equal(
    (await handler(request(host, "/build-target.json"))).uri,
    "/generations/wallet-gen-fresh/build-target.json",
  )
  assert.equal(
    (await handler(request(host, "/build-target.json", undefined, "HEAD"))).uri,
    "/generations/wallet-gen-fresh/build-target.json",
  )
  assert.equal(
    (await handler(request(host, "/build-target.json", undefined, "POST"))).statusCode,
    503,
  )
  assert.equal((await handler(request(host, "/assets/app.js"))).statusCode, 503)
  assert.equal(
    (await handler(request("wallet-pr-12.staging.zk.money", "/build-target.json"))).statusCode,
    503,
  )
})

test("generation metadata exemption keeps bridge, assets and other methods gated", async () => {
  const handler = load({ "preview-basic-auth": CREDENTIAL })
  const host = "wallet-gen-fresh.staging.zk.money"
  for (const uri of ["/bridge.html", "/assets/app.js", "/", "/build-target.json/", "/svc/usage"]) {
    assert.equal((await handler(request(host, uri))).statusCode, 401, uri)
  }
  for (const method of ["POST", "PUT", "DELETE", "OPTIONS"]) {
    assert.equal(
      (await handler(request(host, "/build-target.json", undefined, method))).statusCode,
      401,
      method,
    )
  }
  for (const method of ["GET", "HEAD"]) {
    assert.equal(
      (await handler(request(host, "/build-target.json", undefined, method))).uri,
      "/generations/wallet-gen-fresh/build-target.json",
    )
  }
  assert.equal((await handler(request(CANONICAL, "/build-target.json"))).statusCode, 503)
})
