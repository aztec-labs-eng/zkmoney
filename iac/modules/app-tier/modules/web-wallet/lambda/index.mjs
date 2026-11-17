// Generic same-origin /svc/* proxy behind the web-wallet distribution. Terraform ships the stub
// zip; `deployctl web deploy` rolls this file via update-function-code.
//
// The route table and every value it references live in SSM under the tier's web-wallet/ bundle
// (seeded by iac/scripts/seed-secrets.sh from iac/secrets/manifest.json):
//
//   web-wallet/PROXY_ROUTES = {
//     "<name>": {
//       "upstream": "https://…",              // base URL, no trailing slash
//       "paths": ["/v2/attestation", …],      // exact-path allowlist under /svc/<name>
//       "headers": { "x-api-key": "SOME_KEY" } // values NAME sibling params in the bundle
//     }, …
//   }
//
// A request is POST /svc/<name><path>; anything not in the table is 404. Injected header values
// never ship in the public bundle and never enter tfstate. CloudFront is the only legitimate
// caller: it stamps x-origin-verify, so the public Function URL is not a basic-auth bypass.
//
// Only the predicate route answers cross-origin, and only to the mobile app's wallet page
// (packages/mobile-engine), served at zkm-engine://app on iOS and from Android's
// WebViewAssetLoader host. Every other caller stays same-origin.
//
// Upstream headers are rebuilt from scratch, so no viewer header reaches an upstream unless it is
// copied below. The origin request policy adds every CloudFront viewer location header; only the
// country and its first-level region leave, and only to the usage events route, as
// `x-viewer-geo: CC` or `CC-RRR`. zkmoney-api decides which events keep it.
import { SSMClient, GetParametersByPathCommand } from "@aws-sdk/client-ssm";

const ssm = new SSMClient({});
const BUNDLE_TTL_MS = 5 * 60 * 1000;
const UPSTREAM_TIMEOUT_MS = 8_000;
const VIEWER_GEO_ROUTE = { name: "usage", path: "/events" };
const CORS_ROUTE = "predicate";
const CORS_ORIGINS = ["zkm-engine://app", "https://appassets.androidplatform.net"];
const COUNTRY = /^[A-Z]{2}$/;
const REGION = /^[A-Z0-9]{1,3}$/;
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
// them, except that it adds no region for AWS-network viewers (docs/analytics/dashboards.md §8). A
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

export const handler = async (event) => {
  if (event.headers?.["x-origin-verify"] !== process.env.ORIGIN_VERIFY) {
    return json(403, { error: "forbidden" });
  }
  const match = (event.rawPath ?? "").match(/^\/svc\/([a-z-]+)(\/.*)$/);
  const method = event.requestContext?.http?.method;
  const origin = event.headers?.origin;
  const corsOrigin =
    match?.[1] === CORS_ROUTE && CORS_ORIGINS.includes(origin) ? origin : undefined;
  if (method !== "POST" && !(method === "OPTIONS" && corsOrigin)) {
    return json(405, { error: "method not allowed" });
  }
  if (!match) return json(404, { error: "unknown path" });
  const [, name, subpath] = match;

  const params = await loadBundle();
  const routes = params.PROXY_ROUTES ? JSON.parse(params.PROXY_ROUTES) : {};
  const route = routes[name];
  if (!route || !route.paths?.includes(subpath)) return json(404, { error: "unknown path" });
  if (method === "OPTIONS") {
    return {
      statusCode: 204,
      headers: {
        "access-control-allow-origin": corsOrigin,
        "access-control-allow-methods": "POST",
        "access-control-allow-headers": "content-type",
        vary: "origin",
      },
    };
  }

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
  return {
    statusCode: upstream.status,
    headers: {
      "content-type": upstream.headers.get("content-type") ?? "application/json",
      ...(corsOrigin && { "access-control-allow-origin": corsOrigin }),
      ...(name === CORS_ROUTE && { vary: "origin" }),
    },
    body: await upstream.text(),
  };
};
