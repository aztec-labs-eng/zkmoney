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
//       "get": ["/chart/[a-z]+:0x…", …],      // patterns of the GETs under /svc/<name>
//       "query": { "period": "1h|1d", … },    // the query parameters a GET keeps, each by its pattern
//       "cacheSeconds": 60                    // how long a GET's 200 answer is kept
//     }, …
//   }
//
// A request is POST /svc/<name><path>, or GET /svc/<name><path> on a route with `get`; anything
// not in the table is 404. Injected header values never ship in the public bundle and never enter
// tfstate. CloudFront is the only legitimate caller: it stamps x-origin-verify, so the public
// Function URL is not a basic-auth bypass.
//
// A GET reads public JSON from a third party, such as a token's price. Its upstream sees no viewer
// header, only the route's own credential if it names one, so it cannot tell one person from
// another, and this instance answers a repeated GET from memory for `cacheSeconds`, or for a few
// seconds when the answer is a failure.
// Each pattern must match the whole path or value.
//
// Upstream headers are rebuilt from scratch, so no viewer header reaches an upstream unless it is
// copied below. The origin request policy adds every CloudFront viewer location header; only the
// country and its first-level region leave, and only to the usage events route, as
// `x-viewer-geo: CC` or `CC-RRR`. zkmoney-api decides which events keep it. The same route gets the
// viewer's User-Agent as `x-viewer-user-agent`, which zkmoney-api reads only into the marketing
// pings' device and browser buckets.
//
// The mobile app's hidden wallet page posts to the usage and predicate routes, and reads the prices
// and market routes, from its own origin (a custom scheme on iOS, the WebView asset loader on
// Android). Its posts are text/plain and its reads are plain GETs, so neither preflights. The
// response names that origin, and only that one, so the page can read the answer. Neither origin
// proves the caller is the app: the answers are uncredentialed and hold nothing private.
import { SSMClient, GetParametersByPathCommand } from "@aws-sdk/client-ssm";

const ssm = new SSMClient({});
const BUNDLE_TTL_MS = 5 * 60 * 1000;
const UPSTREAM_TIMEOUT_MS = 8_000;
const VIEWER_GEO_ROUTE = { name: "usage", path: "/events" };
const APP_PAGE_ROUTES = new Set(["usage", "predicate", "prices", "market"]);
const APP_PAGE_ORIGINS = new Set(["zkm-engine://app", "https://appassets.androidplatform.net"]);
const COUNTRY = /^[A-Z]{2}$/;
const USER_AGENT_MAX = 512;
const REGION = /^[A-Z0-9]{1,3}$/;
const KEPT_ANSWERS = 500;
// How long a route that keeps answers keeps a failed one, so a throttled upstream is not asked
// again by every wallet's poll.
const FAILED_ANSWER_MS = 5_000;
// Each route's kept answers apart, so reads on one route never push another's out.
const answers = new Map();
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

// The route's headers, each value read from the bundle param it names; undefined when one is unset.
function injected(route, params) {
  const headers = {};
  for (const [header, paramName] of Object.entries(route.headers ?? {})) {
    const value = params[paramName];
    if (!value) return undefined;
    headers[header] = value;
  }
  return headers;
}

// The answer, with the app page's origin named on a copy, so a kept GET answer never carries one
// caller's origin to the next.
function forAppPage(name, origin, response) {
  if (!APP_PAGE_ROUTES.has(name) || !APP_PAGE_ORIGINS.has(origin)) return response;
  return {
    ...response,
    headers: { ...response.headers, "access-control-allow-origin": origin, vary: "origin" },
  };
}

const anchored = (pattern) => new RegExp(`^(?:${pattern})$`);

// A GET the route's patterns allow, with the query parameters the route names, each of which must
// match its own pattern. The answer is the upstream's JSON and nothing else: this origin serves the
// wallet, so an upstream's HTML must never reach a browser from it.
async function get(route, name, subpath, query, params) {
  const kept = [];
  for (const [key, pattern] of Object.entries(route.query ?? {})) {
    const value = query?.[key];
    if (value === undefined) continue;
    if (!anchored(pattern).test(value)) return json(400, { error: `bad ${key}` });
    kept.push(`${key}=${encodeURIComponent(value)}`);
  }
  const url = `${route.upstream}${subpath}${kept.length ? `?${kept.join("&")}` : ""}`;
  const maxAge = (route.cacheSeconds ?? 0) * 1000;
  if (!answers.has(name)) answers.set(name, new Map());
  const routeAnswers = answers.get(name);
  const held = routeAnswers.get(url);
  if (held && Date.now() < held.until) return held.answer;
  const headers = injected(route, params);
  if (!headers) return json(503, { error: `${name} upstream credential unavailable` });

  const answer = await fetch(url, {
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  })
    .then(async (upstream) =>
      // The wallet polls and this instance holds the answer, so no browser or edge keeps a copy.
      (upstream.headers.get("content-type") ?? "").includes("json")
        ? {
            statusCode: upstream.status,
            headers: { "content-type": "application/json", "cache-control": "no-store" },
            body: await upstream.text(),
          }
        : json(upstream.status === 200 ? 502 : upstream.status, { error: `${name} upstream` }),
    )
    // A timeout or a dropped connection, before or during the body, is a failed answer too.
    .catch(() => json(502, { error: `${name} upstream` }));
  const keptFor = answer.statusCode === 200 ? maxAge : Math.min(maxAge, FAILED_ANSWER_MS);
  if (keptFor > 0) {
    if (routeAnswers.size >= KEPT_ANSWERS) routeAnswers.delete(routeAnswers.keys().next().value);
    routeAnswers.set(url, { until: Date.now() + keptFor, answer });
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
    if (!route.get.some((pattern) => anchored(pattern).test(subpath))) {
      return json(404, { error: "unknown path" });
    }
    const answer = await get(route, name, subpath, event.queryStringParameters, params);
    return forAppPage(name, event.headers?.origin, answer);
  }
  if (!route || !route.paths?.includes(subpath)) return json(404, { error: "unknown path" });

  const credentials = injected(route, params);
  if (!credentials) return json(503, { error: `${name} upstream credential unavailable` });
  const headers = { "content-type": "application/json", ...credentials };
  // Preserve the caller for upstream per-IP rate limits (CloudFront put the real client IP in
  // x-forwarded-for; without this every request rate-limits as one Lambda).
  headers["x-forwarded-for"] = event.headers?.["x-forwarded-for"] ?? "";
  if (name === VIEWER_GEO_ROUTE.name && subpath === VIEWER_GEO_ROUTE.path) {
    const geo = viewerGeo(event.headers);
    if (geo) headers["x-viewer-geo"] = geo;
    const userAgent = event.headers?.["user-agent"];
    if (typeof userAgent === "string" && userAgent) {
      headers["x-viewer-user-agent"] = userAgent.slice(0, USER_AGENT_MAX);
    }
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
  return forAppPage(name, event.headers?.origin, {
    statusCode: upstream.status,
    headers: { "content-type": upstream.headers.get("content-type") ?? "application/json" },
    body: await upstream.text(),
  });
};
