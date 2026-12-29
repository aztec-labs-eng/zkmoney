// The /svc proxy under node's test runner: the deployed source with SSM and the upstream fetch
// replaced by fakes, so no request leaves the process. Run from the repo root:
//   node --test iac/modules/app-tier/modules/web-wallet/lambda/index.test.mjs
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import vm from "node:vm"

const ORIGIN_VERIFY = "cloudfront-only"
const ROUTES = {
  usage: {
    upstream: "https://api.test/v1/usage",
    paths: ["/events", "/paylink-events", "/error-reports", "/feedback"],
    headers: { "x-metrics-key": "ZKMONEY_METRICS_KEY" },
  },
  predicate: {
    upstream: "https://predicate.test",
    paths: ["/v2/attestation"],
    headers: { "x-api-key": "PREDICATE_API_KEY" },
  },
  other: {
    upstream: "https://other.test",
    paths: ["/x"],
  },
  prices: {
    upstream: "https://prices.test",
    get: ["/(prices/current|percentage|chart)/ethereum:0x[0-9a-fA-F]{40}"],
    query: { period: "24h|1h", span: "[0-9]{1,3}", start: "[0-9]{10}" },
    cacheSeconds: 60,
  },
  market: {
    upstream: "https://market.test",
    get: ["/v2/cryptocurrency/quotes/latest"],
    query: { id: "[0-9]{1,7}" },
    headers: { "x-cmc_pro_api_key": "CMC_API_KEY" },
    cacheSeconds: 900,
  },
}
const PARAMS = {
  PROXY_ROUTES: JSON.stringify(ROUTES),
  ZKMONEY_METRICS_KEY: "k".repeat(64),
  PREDICATE_API_KEY: "predicate-key",
  CMC_API_KEY: "cmc-key",
}

// Every viewer location header the managed origin request policy adds, besides the two kept.
const OTHER_LOCATION = {
  "cloudfront-viewer-address": "198.51.100.10:46532",
  "cloudfront-viewer-asn": "64496",
  "cloudfront-viewer-city": "San%20Jose",
  "cloudfront-viewer-country-name": "United%20States",
  "cloudfront-viewer-country-region-name": "California",
  "cloudfront-viewer-latitude": "37.33",
  "cloudfront-viewer-longitude": "-121.89",
  "cloudfront-viewer-metro-code": "807",
  "cloudfront-viewer-postal-code": "95113",
  "cloudfront-viewer-time-zone": "America/Los_Angeles",
}

function load(reply = () => new Response(null, { status: 204 }), clock = Date, params = PARAMS) {
  const source = readFileSync(new URL("./index.mjs", import.meta.url), "utf8")
    .replace(/import .* from "@aws-sdk\/client-ssm";/, "")
    .replace("export const handler", "const handler")
  const sent = []
  const handler = vm.runInNewContext(`${source}\nhandler`, {
    SSMClient: class {
      async send() {
        return {
          Parameters: Object.entries(params).map(([Name, Value]) => ({
            Name: `/t/${Name}`,
            Value,
          })),
        }
      }
    },
    GetParametersByPathCommand: class {},
    process: { env: { SECRETS_PATH: "/t/", ORIGIN_VERIFY } },
    Date: clock,
    fetch: async (url, init) => {
      sent.push({ url, headers: { ...init.headers } })
      return reply()
    },
    Response,
    Buffer,
    AbortSignal,
  })
  return { handler, sent }
}

const call = (handler, rawPath, headers = {}) =>
  handler({
    rawPath,
    headers: { "x-origin-verify": ORIGIN_VERIFY, "x-forwarded-for": "192.0.2.1", ...headers },
    requestContext: { http: { method: "POST" } },
    body: "{}",
  })

async function upstreamHeaders(rawPath, headers) {
  const { handler, sent } = load()
  const response = await call(handler, rawPath, headers)
  assert.equal(response.statusCode, 204)
  assert.equal(sent.length, 1)
  return sent[0].headers
}

test("sends the viewer's country and region to the usage events route", async () => {
  const headers = await upstreamHeaders("/svc/usage/events", {
    "cloudfront-viewer-country": "US",
    "cloudfront-viewer-country-region": "CA",
    ...OTHER_LOCATION,
  })
  assert.deepEqual(headers, {
    "content-type": "application/json",
    "x-metrics-key": PARAMS.ZKMONEY_METRICS_KEY,
    "x-forwarded-for": "192.0.2.1",
    "x-viewer-geo": "US-CA",
  })
})

test("sends a country alone when the region is absent or malformed", async () => {
  for (const region of [undefined, "", "ca", "CALI", "C-A", "CA,NY", "CA "]) {
    const headers = await upstreamHeaders("/svc/usage/events", {
      "cloudfront-viewer-country": "GB",
      ...(region === undefined ? {} : { "cloudfront-viewer-country-region": region }),
    })
    assert.equal(headers["x-viewer-geo"], "GB", `region ${JSON.stringify(region)}`)
  }
  const numeric = await upstreamHeaders("/svc/usage/events", {
    "cloudfront-viewer-country": "JP",
    "cloudfront-viewer-country-region": "13",
  })
  assert.equal(numeric["x-viewer-geo"], "JP-13")
})

test("sends nothing without a well-formed country, whatever the region says", async () => {
  for (const country of [undefined, "", "us", "USA", "U1", "US,GB", " US"]) {
    const headers = await upstreamHeaders("/svc/usage/events", {
      ...(country === undefined ? {} : { "cloudfront-viewer-country": country }),
      "cloudfront-viewer-country-region": "CA",
    })
    assert.equal(headers["x-viewer-geo"], undefined, `country ${JSON.stringify(country)}`)
  }
})

test("drops a viewer-sent x-viewer-geo and any other location header", async () => {
  const forged = { "x-viewer-geo": "FR-IDF", "cf-ipcountry": "DE", "x-country": "DE" }
  const without = await upstreamHeaders("/svc/usage/events", forged)
  assert.equal(without["x-viewer-geo"], undefined)
  const withEdge = await upstreamHeaders("/svc/usage/events", {
    ...forged,
    ...OTHER_LOCATION,
    "cloudfront-viewer-country": "US",
  })
  assert.equal(withEdge["x-viewer-geo"], "US")
  for (const name of [...Object.keys(OTHER_LOCATION), "cf-ipcountry", "x-country"]) {
    assert.equal(withEdge[name], undefined, name)
  }
})

test("keeps location off every other route and usage path", async () => {
  const location = {
    "cloudfront-viewer-country": "US",
    "cloudfront-viewer-country-region": "CA",
    ...OTHER_LOCATION,
  }
  for (const path of [
    "/svc/usage/paylink-events",
    "/svc/usage/error-reports",
    "/svc/usage/feedback",
  ]) {
    const headers = await upstreamHeaders(path, location)
    assert.equal(headers["x-viewer-geo"], undefined, path)
    assert.equal(headers["x-metrics-key"], PARAMS.ZKMONEY_METRICS_KEY, path)
  }
  const predicate = await upstreamHeaders("/svc/predicate/v2/attestation", location)
  assert.deepEqual(predicate, {
    "content-type": "application/json",
    "x-api-key": "predicate-key",
    "x-forwarded-for": "192.0.2.1",
  })
})

test("sends the viewer's User-Agent to the usage events route only, cut to 512 characters", async () => {
  const safari = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Version/18.1 Safari/604.1"
  const events = await upstreamHeaders("/svc/usage/events", { "user-agent": safari })
  assert.equal(events["x-viewer-user-agent"], safari)
  assert.equal(events["user-agent"], undefined)
  const long = await upstreamHeaders("/svc/usage/events", { "user-agent": "a".repeat(600) })
  assert.equal(long["x-viewer-user-agent"], "a".repeat(512))
  for (const path of ["/svc/usage/paylink-events", "/svc/usage/error-reports", "/svc/predicate/v2/attestation"]) {
    const headers = await upstreamHeaders(path, { "user-agent": safari })
    assert.equal(headers["x-viewer-user-agent"], undefined, path)
  }
  const forged = await upstreamHeaders("/svc/usage/events", { "x-viewer-user-agent": "forged" })
  assert.equal(forged["x-viewer-user-agent"], undefined)
})

// Copied out of the handler's realm, so a strict deep comparison sees a plain object.
async function responseHeaders(rawPath, headers) {
  const { handler } = load()
  const response = await call(handler, rawPath, headers)
  assert.equal(response.statusCode, 204)
  return { ...response.headers }
}

test("names the mobile app page's origin on every usage answer, so the page can read it", async () => {
  for (const origin of ["zkm-engine://app", "https://appassets.androidplatform.net"]) {
    for (const path of ROUTES.usage.paths) {
      assert.deepEqual(
        await responseHeaders(`/svc/usage${path}`, { origin }),
        {
          "content-type": "application/json",
          "access-control-allow-origin": origin,
          "vary": "origin",
        },
        `${origin} ${path}`,
      )
    }
  }
})

test("names the app page's origin on an error answer too, with its status and body", async () => {
  const { handler } = load(
    () =>
      new Response('{"error":"Too many events"}', {
        status: 429,
        headers: { "content-type": "application/json; charset=utf-8" },
      }),
  )
  const response = await call(handler, "/svc/usage/error-reports", { origin: "zkm-engine://app" })
  assert.equal(response.statusCode, 429)
  assert.equal(response.body, '{"error":"Too many events"}')
  assert.deepEqual(
    { ...response.headers },
    {
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": "zkm-engine://app",
      "vary": "origin",
    },
  )
})

test("names the app page's origin on a screening answer, and sends Predicate JSON with the key", async () => {
  for (const origin of ["zkm-engine://app", "https://appassets.androidplatform.net"]) {
    const { handler, sent } = load()
    const response = await call(handler, "/svc/predicate/v2/attestation", {
      origin,
      "content-type": "text/plain;charset=UTF-8",
    })
    assert.deepEqual(
      { ...response.headers },
      {
        "content-type": "application/json",
        "access-control-allow-origin": origin,
        "vary": "origin",
      },
    )
    assert.equal(sent[0].headers["content-type"], "application/json")
    assert.equal(sent[0].headers["x-api-key"], PARAMS.PREDICATE_API_KEY)
  }
})

const OTHER_ORIGINS = [
  undefined,
  "",
  "null",
  "https://wallet.zk.money",
  "zkm-engine://app.evil.test",
  "zkm-engine://App",
  "zkm-engine://app/",
  "http://appassets.androidplatform.net",
  "https://appassets.androidplatform.net.evil.test",
  "zkm-engine://app, https://evil.test",
]

test("names no other origin", async () => {
  for (const origin of OTHER_ORIGINS) {
    assert.deepEqual(
      await responseHeaders("/svc/usage/events", origin === undefined ? {} : { origin }),
      { "content-type": "application/json" },
      JSON.stringify(origin),
    )
    assert.deepEqual(
      await responseHeaders(
        "/svc/predicate/v2/attestation",
        origin === undefined ? {} : { origin },
      ),
      { "content-type": "application/json" },
      `predicate ${JSON.stringify(origin)}`,
    )
  }
})

test("names no origin on a route the app page does not use", async () => {
  for (const origin of ["zkm-engine://app", "https://appassets.androidplatform.net"]) {
    assert.deepEqual(
      await responseHeaders("/svc/other/x", { origin }),
      { "content-type": "application/json" },
      origin,
    )
  }
})

test("refuses a caller without CloudFront's origin credential before any upstream call", async () => {
  const { handler, sent } = load()
  const response = await handler({
    rawPath: "/svc/usage/events",
    headers: { "cloudfront-viewer-country": "US", "x-viewer-geo": "US-CA" },
    requestContext: { http: { method: "POST" } },
    body: "{}",
  })
  assert.equal(response.statusCode, 403)
  assert.equal(sent.length, 0)
})

const COIN = `ethereum:0x${"c0".repeat(20)}`
const VIEWER = {
  "x-origin-verify": ORIGIN_VERIFY,
  "x-forwarded-for": "192.0.2.1",
  "x-obsidion-viewer-ip": "192.0.2.1",
  "cloudfront-viewer-country": "US",
  "cookie": "session=1",
}
const get = (handler, rawPath, queryStringParameters, headers = {}) =>
  handler({
    rawPath,
    queryStringParameters,
    headers: { ...VIEWER, ...headers },
    requestContext: { http: { method: "GET" } },
  })
const priced = () => new Response('{"coins":{}}', { headers: { "content-type": "text/json" } })
const GET_HEADERS = { "content-type": "application/json", "cache-control": "no-store" }
const PRICE = `/svc/prices/prices/current/${COIN}`

test("a GET reaches the upstream with the query it keeps and no viewer header", async () => {
  const { handler, sent } = load(priced)
  const response = await get(handler, `/svc/prices/chart/${COIN}`, {
    start: "1797170400",
    span: "24",
    period: "1h",
    end: "0",
  })

  assert.equal(response.statusCode, 200)
  assert.equal(response.body, '{"coins":{}}')
  assert.deepEqual(
    { ...response.headers },
    { "content-type": "application/json", "cache-control": "no-store" },
  )
  assert.deepEqual(sent, [
    { url: `https://prices.test/chart/${COIN}?period=1h&span=24&start=1797170400`, headers: {} },
  ])
})

test("names the app page's origin on every price and market answer, so Invest can read it", async () => {
  for (const origin of ["zkm-engine://app", "https://appassets.androidplatform.net"]) {
    const { handler } = load(priced)
    for (const [path, query] of [
      [PRICE],
      ["/svc/market/v2/cryptocurrency/quotes/latest", { id: "1027" }],
    ]) {
      const response = await get(handler, path, query, { origin })
      assert.equal(response.statusCode, 200, path)
      assert.deepEqual(
        { ...response.headers },
        { ...GET_HEADERS, "access-control-allow-origin": origin, "vary": "origin" },
        `${origin} ${path}`,
      )
    }
  }
})

test("names no other origin on a GET", async () => {
  const { handler } = load(priced)
  for (const origin of OTHER_ORIGINS) {
    const response = await get(handler, PRICE, undefined, { origin })
    assert.deepEqual({ ...response.headers }, GET_HEADERS, JSON.stringify(origin))
  }
})

test("a kept answer names no earlier caller's origin", async () => {
  const { handler, sent } = load(priced)
  const app = await get(handler, PRICE, undefined, { origin: "zkm-engine://app" })
  assert.equal(app.headers["access-control-allow-origin"], "zkm-engine://app")

  assert.deepEqual({ ...(await get(handler, PRICE)).headers }, GET_HEADERS)
  const android = "https://appassets.androidplatform.net"
  const next = await get(handler, PRICE, undefined, { origin: android })
  assert.equal(next.headers["access-control-allow-origin"], android)
  assert.equal(sent.length, 1)
})

test("a GET carries its route's credential, and is refused before any upstream call without it", async () => {
  const { handler, sent } = load(priced)
  const path = "/svc/market/v2/cryptocurrency/quotes/latest"
  assert.equal((await get(handler, path, { id: "1027" })).statusCode, 200)
  assert.deepEqual(sent, [
    {
      url: "https://market.test/v2/cryptocurrency/quotes/latest?id=1027",
      headers: { "x-cmc_pro_api_key": "cmc-key" },
    },
  ])

  const keyless = load(priced, Date, { ...PARAMS, CMC_API_KEY: "" })
  const refused = await get(keyless.handler, path, { id: "1027" })
  assert.equal(refused.statusCode, 503)
  assert.equal(keyless.sent.length, 0)
})

test("a repeated GET is answered from memory until its answer is older than cacheSeconds", async () => {
  let now = 1_000_000
  const { handler, sent } = load(priced, { now: () => now })
  const path = `/svc/prices/prices/current/${COIN}`

  const first = await get(handler, path)
  now += 59_000
  assert.deepEqual(await get(handler, path), first)
  assert.equal(sent.length, 1)
  await get(handler, path, { span: "7" })
  assert.equal(sent.length, 2)
  now += 1_000
  await get(handler, path)
  assert.equal(sent.length, 3)
})

test("the oldest kept answer makes room for a new one", async () => {
  const { handler, sent } = load(priced)
  const read = (i) =>
    get(handler, `/svc/prices/chart/${COIN}`, { start: String(1_000_000_000 + i) })

  for (let i = 0; i <= 500; i++) await read(i)
  assert.equal(sent.length, 501)
  await read(500)
  await read(1)
  assert.equal(sent.length, 501)
  await read(0)
  assert.equal(sent.length, 502)
})

test("a GET's failed answer is passed on and kept for five seconds, so a throttled upstream rests", async () => {
  let now = 1_000_000
  const failed = () => Response.json({ error: "slow down" }, { status: 429 })
  const { handler, sent } = load(failed, { now: () => now })
  const path = `/svc/prices/prices/current/${COIN}`

  const response = await get(handler, path)
  assert.equal(response.statusCode, 429)
  assert.equal(response.body, '{"error":"slow down"}')
  assert.equal(response.headers["cache-control"], "no-store")
  now += 4_999
  assert.deepEqual(await get(handler, path), response)
  assert.equal(sent.length, 1)
  now += 1
  await get(handler, path)
  assert.equal(sent.length, 2)
})

test("an upstream that never answers, or drops its body, is a failed answer, kept like one", async () => {
  const dropped = () =>
    new Response(
      new ReadableStream({ start: (controller) => controller.error(new Error("reset")) }),
      {
        headers: { "content-type": "application/json" },
      },
    )
  for (const reply of [() => Promise.reject(new Error("timeout")), dropped]) {
    const { handler, sent } = load(reply)
    const path = `/svc/prices/prices/current/${COIN}`

    const response = await get(handler, path)
    assert.equal(response.statusCode, 502)
    assert.equal(response.body, '{"error":"prices upstream"}')
    assert.deepEqual(await get(handler, path), response)
    assert.equal(sent.length, 1)
  }
})

test("an upstream answer that is not JSON never reaches the browser", async () => {
  const html = (status) => () =>
    new Response("<script>alert(1)</script>", { status, headers: { "content-type": "text/html" } })
  for (const [upstream, status] of [
    [200, 502],
    [403, 403],
  ]) {
    const { handler } = load(html(upstream))
    const path = `/svc/prices/prices/current/${COIN}`
    const response = await get(handler, path)

    assert.equal(response.statusCode, status)
    assert.equal(response.headers["content-type"], "application/json")
    assert.equal(response.body, '{"error":"prices upstream"}')
    assert.deepEqual(await get(handler, path), response)
  }
})

test("refuses a GET no pattern allows, and any GET on a route without patterns", async () => {
  const { handler, sent } = load(priced)
  for (const [path, status, query] of [
    ["/svc/prices/prices/current/ethereum:0x12", 404],
    [`/svc/prices/prices/historical/1/${COIN}`, 404],
    [`/svc/prices/chart/${COIN}/../../admin`, 404],
    [`/svc/prices/x/chart/${COIN}`, 404],
    [`/svc/prices/chart/${COIN}`, 400, { period: "<script>" }],
    [`/svc/prices/chart/${COIN}`, 400, { span: "24&start=1" }],
    [`/svc/prices/chart/${COIN}`, 400, { period: "1h", start: "17" }],
    ["/svc/usage/events", 405],
    ["/svc/predicate/v2/attestation", 405],
    ["/svc/nowhere/x", 405],
  ]) {
    assert.equal((await get(handler, path, query)).statusCode, status, path)
  }
  assert.equal((await call(handler, `/svc/prices/chart/${COIN}`)).statusCode, 404)
  assert.equal(sent.length, 0)
})

// The wallet's reads are written in packages/front-core/src/engine/prices/assetPrices.ts and the
// route that admits them is seeded from the manifest: a drift between the two answers 400 or 404.
// The chart periods and spans are read from the wallet's own table.
test("each tier's seeded prices route admits the wallet's three reads", async () => {
  const wallet = readFileSync(
    new URL(
      "../../../../../../packages/front-core/src/engine/prices/assetPrices.ts",
      import.meta.url,
    ),
    "utf8",
  )
  const charts = [...wallet.matchAll(/span: (\d+), period: "(\w+)"/g)].map(([, span, period]) => ({
    span,
    period,
  }))
  assert.ok(charts.length > 0, "no chart period read from assetPrices.ts")
  const manifest = JSON.parse(
    readFileSync(new URL("../../../../../secrets/manifest.json", import.meta.url), "utf8"),
  )
  const seeded = manifest.entries.find((entry) => entry.path === "web-wallet/PROXY_ROUTES").default
  const weth = "ethereum:0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"
  for (const tier of ["dev", "staging", "prod"]) {
    const { handler, sent } = load(priced, Date, { ...PARAMS, PROXY_ROUTES: seeded[tier] })
    for (const [path, query] of [
      [`/prices/current/${weth}`],
      [`/percentage/${weth}`, { period: "24h", timestamp: "1797253920" }],
      ...charts.map((chart) => [`/chart/${weth}`, { ...chart, start: "1766016000" }]),
    ]) {
      assert.equal((await get(handler, `/svc/prices${path}`, query)).statusCode, 200, tier + path)
    }
    assert.equal(sent.length, 2 + charts.length)
    assert.ok(sent.every(({ url }) => url.startsWith("https://coins.llama.fi/")))
  }
})

// The wallet's market read is written in packages/front-core/src/engine/prices/assetMarket.ts.
test("each tier's seeded market route admits ETH's read and no unlisted id, with the CoinMarketCap key", async () => {
  const wallet = readFileSync(
    new URL(
      "../../../../../../packages/front-core/src/engine/prices/assetMarket.ts",
      import.meta.url,
    ),
    "utf8",
  )
  const [, read] = wallet.match(/`\$\{baseUrl\}(\/[^?`]+)\?id=/) ?? []
  assert.ok(read, "no market read found in assetMarket.ts")
  const manifest = JSON.parse(
    readFileSync(new URL("../../../../../secrets/manifest.json", import.meta.url), "utf8"),
  )
  const seeded = manifest.entries.find((entry) => entry.path === "web-wallet/PROXY_ROUTES").default
  for (const tier of ["dev", "staging", "prod"]) {
    const { handler, sent } = load(priced, Date, { ...PARAMS, PROXY_ROUTES: seeded[tier] })
    assert.equal((await get(handler, `/svc/market${read}`, { id: "1027" })).statusCode, 200, tier)
    // An id the wallet lists no asset for would spend a credit on every uncached value.
    assert.equal((await get(handler, `/svc/market${read}`, { id: "2" })).statusCode, 400, tier)
    assert.deepEqual(sent, [
      {
        url: `https://pro-api.coinmarketcap.com${read}?id=1027`,
        headers: { "X-CMC_PRO_API_KEY": "cmc-key" },
      },
    ])
  }
})

// The API edge strips headers it does not list, and zkmoney-api reads one fixed name. A drift in either
// ends geography without an error, so this check runs with the proxy tests on every CI plan.
test("uses the header name the API edge forwards and the API reads", () => {
  const edge = readFileSync(new URL("../../../zkmoney-api.tf", import.meta.url), "utf8")
  const forwarded = edge
    .match(/forward_headers\s*=\s*\[([^\]]*)\]/)[1]
    .split(",")
    .map((header) => header.trim().replace(/"/g, ""))
  assert.ok(forwarded.includes("x-viewer-geo"), forwarded.join(", "))
  assert.ok(forwarded.includes("x-viewer-user-agent"), forwarded.join(", "))
  const api = readFileSync(
    new URL("../../../../../../packages/backend/zkmoney-api/src/routes/events.ts", import.meta.url),
    "utf8",
  )
  assert.match(api, /export const VIEWER_GEO_HEADER = "x-viewer-geo"/)
  assert.match(api, /export const VIEWER_USER_AGENT_HEADER = "x-viewer-user-agent"/)
})

// The proxy sends the header on every usage event, including those the API keeps no geography for,
// so the API edge's WAF must redact it from its logs and keep request samples off.
test("keeps the header out of the API edge's WAF logs", () => {
  const edge = readFileSync(new URL("../../../zkmoney-api.tf", import.meta.url), "utf8")
  assert.match(edge, /web_acl_arn\s*=\s*one\(module\.waf_cloudfront\[\*\]\.web_acl_arn\)/)
  const waf = readFileSync(new URL("../../../waf.tf", import.meta.url), "utf8")
  const acl = waf.match(/module "waf_cloudfront" \{\n([\s\S]*?)\n\}\n/)[1]
  const redacted = [
    ...acl.match(/redacted_headers\s*=\s*\[([^\]]*)\]/)[1].matchAll(/"([^"]+)"/g),
  ].map(([, header]) => header)
  assert.ok(redacted.includes("x-viewer-geo"), redacted.join(", "))
  assert.ok(redacted.includes("x-viewer-user-agent"), redacted.join(", "))
  assert.match(acl, /sampled_requests_enabled\s*=\s*false/)
})
