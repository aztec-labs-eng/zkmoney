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
}
const PARAMS = {
  PROXY_ROUTES: JSON.stringify(ROUTES),
  ZKMONEY_METRICS_KEY: "k".repeat(64),
  PREDICATE_API_KEY: "predicate-key",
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

function load(params = PARAMS, upstreamStatus = 204) {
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
    fetch: async (url, init) => {
      sent.push({ url, headers: { ...init.headers } })
      return new Response(upstreamStatus === 204 ? null : JSON.stringify({ error: "invalid event" }), {
        status: upstreamStatus,
        headers: { "content-type": "application/json" },
      })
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

test("exposes only the public usage POST responses to credential-free browser callers", async () => {
  const { handler } = load()
  for (const path of ["/svc/usage/events", "/svc/usage/error-reports"]) {
    const response = await call(handler, path, { origin: "https://launch.staging.zk.money" })
    assert.equal(response.statusCode, 204)
    assert.equal(response.headers["access-control-allow-origin"], "*", path)
  }
  for (const path of ["/svc/usage/paylink-events", "/svc/usage/feedback", "/svc/predicate/v2/attestation"]) {
    const response = await call(handler, path, { origin: "https://launch.staging.zk.money" })
    assert.equal(response.headers["access-control-allow-origin"], undefined, path)
  }

  const failedUpstream = load(PARAMS, 400)
  const failed = await call(failedUpstream.handler, "/svc/usage/events")
  assert.equal(failed.statusCode, 400)
  assert.equal(failed.headers["access-control-allow-origin"], "*")

  const missingKey = load({ ...PARAMS, ZKMONEY_METRICS_KEY: "" })
  const unavailable = await call(missingKey.handler, "/svc/usage/error-reports")
  assert.equal(unavailable.statusCode, 503)
  assert.equal(unavailable.headers["access-control-allow-origin"], "*")
  assert.equal(missingKey.sent.length, 0)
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
  const api = readFileSync(
    new URL("../../../../../../packages/backend/zkmoney-api/src/routes/events.ts", import.meta.url),
    "utf8",
  )
  assert.match(api, /export const VIEWER_GEO_HEADER = "x-viewer-geo"/)
})

// The proxy sends the header on every usage event, including those the API keeps no geography for,
// so the API edge's WAF must redact it from its logs and keep request samples off.
test("keeps the header out of the API edge's WAF logs", () => {
  const edge = readFileSync(new URL("../../../zkmoney-api.tf", import.meta.url), "utf8")
  assert.match(edge, /web_acl_arn\s*=\s*module\.waf_cloudfront\.web_acl_arn/)
  const waf = readFileSync(new URL("../../../waf.tf", import.meta.url), "utf8")
  const acl = waf.match(/module "waf_cloudfront" \{\n([\s\S]*?)\n\}\n/)[1]
  const redacted = [
    ...acl.match(/redacted_headers\s*=\s*\[([^\]]*)\]/)[1].matchAll(/"([^"]+)"/g),
  ].map(([, header]) => header)
  assert.ok(redacted.includes("x-viewer-geo"), redacted.join(", "))
  assert.match(acl, /sampled_requests_enabled\s*=\s*false/)
})
