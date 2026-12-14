// Generic same-origin /svc/* proxy behind the web-wallet distribution. Terraform ships the stub
// zip; `deployctl web deploy` rolls this file via update-function-code.
//
// The route table and every value it references live in SSM under the tier's web-wallet/ bundle
// (seeded by iac/scripts/seed-secrets.sh from iac/secrets/manifest.json):
//
//   web-wallet/PROXY_ROUTES = {
//     "<name>": {
//       "upstream": "https://…",              // base URL, no trailing slash
//       "paths": ["/v2/attestation", …],      // exact-path allowlist of POSTs under /svc/<name>
//       "headers": { "x-api-key": "SOME_KEY" }, // values NAME sibling params in the bundle
//       "get": ["^/chart/[a-z]+:0x…$", …],    // patterns of the GETs under /svc/<name>
//       "query": ["period", …],               // the query parameters a GET keeps
//       "cacheSeconds": 60                    // how long a GET's 200 answer is kept
//     }, …
//   }
//
// A request is POST /svc/<name><path>, or GET /svc/<name><path> on a route with `get`; anything
// not in the table is 404. Injected header values never ship in the public bundle and never enter
// tfstate. CloudFront is the only legitimate caller: it stamps x-origin-verify, so the public
// Function URL is not a basic-auth bypass.
//
// A GET reads public data from a third party, such as a token's price. Its upstream sees no viewer
// header, so it cannot tell one person from another, and this instance answers a repeated GET from
// memory for `cacheSeconds`.
//
// Upstream headers are rebuilt from scratch, so no viewer header reaches an upstream unless it is
// copied below. The origin request policy adds every CloudFront viewer location header; only the
// country and its first-level region leave, and only to the usage events route, as
// `x-viewer-geo: CC` or `CC-RRR`. zkmoney-api decides which events keep it.
//
// The mobile app's hidden wallet page posts to the usage and predicate routes from its own origin (a
// custom scheme on iOS, the WebView asset loader on Android), as a text/plain request that never
// preflights. The response names that origin, and only that one, so the page can read the answer.
// Neither origin proves the caller is the app: the answers are uncredentialed and hold nothing private.
import { SSMClient, GetParametersByPathCommand } from "@aws-sdk/client-ssm";

const ssm = new SSMClient({});
const BUNDLE_TTL_MS = 5 * 60 * 1000;
const UPSTREAM_TIMEOUT_MS = 8_000;
const VIEWER_GEO_ROUTE = { name: "usage", path: "/events" };
const APP_PAGE_ROUTES = new Set(["usage", "predicate"]);
const APP_PAGE_ORIGINS = new Set(["zkm-engine://app", "https://appassets.androidplatform.net"]);
const COUNTRY = /^[A-Z]{2}$/;
const REGION = /^[A-Z0-9]{1,3}$/;
const KEPT_ANSWERS = 500;
const kept = new Map();
let bundle = null;
let bundleAt = 0;

// Rotation is an `aws ssm put-parameter` + this cache TTL; no deploy.
async function loadBundle() {
  if (bundle && Date.now() - bundleAt < BUNDLE_TTL_MS) return bundle;
  const path = process.env.SECRETS_PATH;
  const loaded = {};
  let nextToken;
  do {
    const out = await ssm.send(
      new GetParametersByPathCommand({ Path: path, WithDecryption: true, NextToken: nextToken }),
    );
    for (const p of out.Parameters ?? []) loaded[p.Name.slice(path.length)] = p.Value;
    nextToken = out.NextToken;
  } while (nextToken);
  bundle = loaded;
  bundleAt = Date.now();
  return bundle;
}

// CloudFront overwrites viewer-sent headers with these names because the origin request policy adds
// them, except that it adds no region for AWS-network viewers (internal-docs/analytics/dashboards.md §8). A
// repeated header arrives comma-joined, fails the format check and is not sent.
function viewerGeo(headers) {
  const country = headers?.["cloudfront-viewer-country"];
  if (typeof country !== "string" || !COUNTRY.test(country)) return undefined;
  const region = headers["cloudfront-viewer-country-region"];
  return typeof region === "string" && REGION.test(region) ? `${country}-${region}` : country;
}

const json = (statusCode, body) => ({
  statusCode,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

// A GET the route's patterns allow, with only the query parameters it keeps.
async function get(route, params, name, subpath, query) {
  const search = (route.query ?? [])
    .filter((key) => typeof query?.[key] === "string")
    .map((key) => `${key}=${encodeURIComponent(query[key])}`)
    .join("&");
  const url = `${route.upstream}${subpath}${search && `?${search}`}`;
  const maxAge = route.cacheSeconds ?? 0;
  const held = kept.get(url);
  if (held && Date.now() - held.at < maxAge * 1000) return held.answer;

  const headers = {};
  for (const [header, paramName] of Object.entries(route.headers ?? {})) {
    const value = params[paramName];
    if (!value) return json(503, { error: `${name} upstream credential unavailable` });
    headers[header] = value;
  }
  const upstream = await fetch(url, { headers, signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });
  const answer = {
    statusCode: upstream.status,
    headers: {
      "content-type": upstream.headers.get("content-type") ?? "application/json",
      "cache-control": upstream.status === 200 ? `public, max-age=${maxAge}` : "no-store",
    },
    body: await upstream.text(),
  };
  if (upstream.status === 200 && maxAge > 0) {
    if (kept.size >= KEPT_ANSWERS) kept.clear();
    kept.set(url, { at: Date.now(), answer });
  }
  return answer;
}

export const handler = async (event) => {
  if (event.headers?.["x-origin-verify"] !== process.env.ORIGIN_VERIFY) {
    return json(403, { error: "forbidden" });
  }
  const method = event.requestContext?.http?.method;
  if (method !== "POST" && method !== "GET") return json(405, { error: "method not allowed" });

  const match = (event.rawPath ?? "").match(/^\/svc\/([a-z-]+)(\/.*)$/);
  if (!match) return json(404, { error: "unknown path" });
  const [, name, subpath] = match;

  const params = await loadBundle();
  const routes = params.PROXY_ROUTES ? JSON.parse(params.PROXY_ROUTES) : {};
  const route = routes[name];
  if (method === "GET") {
    if (!route?.get) return json(405, { error: "method not allowed" });
    if (!route.get.some((pattern) => new RegExp(pattern).test(subpath))) {
      return json(404, { error: "unknown path" });
    }
    return get(route, params, name, subpath, event.queryStringParameters);
  }
  if (!route || !route.paths?.includes(subpath)) return json(404, { error: "unknown path" });

  const headers = { "content-type": "application/json" };
  for (const [header, paramName] of Object.entries(route.headers ?? {})) {
    const value = params[paramName];
    if (!value) return json(503, { error: `${name} upstream credential unavailable` });
    headers[header] = value;
  }
  // Preserve the caller for upstream per-IP rate limits (CloudFront put the real client IP in
  // x-forwarded-for; without this every request rate-limits as one Lambda).
  headers["x-forwarded-for"] = event.headers?.["x-forwarded-for"] ?? "";
  if (name === VIEWER_GEO_ROUTE.name && subpath === VIEWER_GEO_ROUTE.path) {
    const geo = viewerGeo(event.headers);
    if (geo) headers["x-viewer-geo"] = geo;
  }
  // Stamped by the distribution's viewer-request function; this origin only answers that distribution.
  const viewerIp = event.headers?.["x-obsidion-viewer-ip"];
  if (viewerIp) headers["x-obsidion-viewer-ip"] = viewerIp;

  const body = event.isBase64Encoded
    ? Buffer.from(event.body ?? "", "base64").toString("utf8")
    : (event.body ?? "");

  const upstream = await fetch(`${route.upstream}${subpath}`, {
    method: "POST",
    headers,
    body,
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  });
  const responseHeaders = {
    "content-type": upstream.headers.get("content-type") ?? "application/json",
  };
  const origin = event.headers?.origin;
  if (APP_PAGE_ROUTES.has(name) && APP_PAGE_ORIGINS.has(origin)) {
    responseHeaders["access-control-allow-origin"] = origin;
    responseHeaders.vary = "origin";
  }
  return {
    statusCode: upstream.status,
    headers: responseHeaders,
    body: await upstream.text(),
  };
};
