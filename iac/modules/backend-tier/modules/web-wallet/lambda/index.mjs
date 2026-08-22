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
import { SSMClient, GetParametersByPathCommand } from "@aws-sdk/client-ssm";

const ssm = new SSMClient({});
const BUNDLE_TTL_MS = 5 * 60 * 1000;
const UPSTREAM_TIMEOUT_MS = 8_000;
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

const json = (statusCode, body) => ({
  statusCode,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

// One line per invocation: every rejection here returns normally, so Errors only sees a throw.
// Never the body and never the x-forwarded-for contents — `hops` is its depth, nothing more.
const log = (fields) => console.log(JSON.stringify({ at: "svc-proxy", ...fields }));
const hops = (event) =>
  (event.headers?.["x-forwarded-for"] ?? "").split(",").filter((s) => s.trim()).length;

export const handler = async (event) => {
  const method = event.requestContext?.http?.method;
  const rawPath = event.rawPath ?? "";
  const depth = hops(event);

  if (event.headers?.["x-origin-verify"] !== process.env.ORIGIN_VERIFY) {
    log({ code: "origin_verify_failed", status: 403, method, hops: depth });
    return json(403, { error: "forbidden" });
  }
  if (method !== "POST") {
    log({ code: "method_not_allowed", status: 405, method, hops: depth });
    return json(405, { error: "method not allowed" });
  }

  const match = rawPath.match(/^\/svc\/([a-z-]+)(\/.*)$/);
  if (!match) {
    log({ code: "malformed_path", status: 404, hops: depth });
    return json(404, { error: "unknown path" });
  }
  const [, name, subpath] = match;
  // Caller-controlled; bounded so a junk path can't inflate ingest.
  const target = subpath.slice(0, 128);

  const params = await loadBundle();
  const routes = params.PROXY_ROUTES ? JSON.parse(params.PROXY_ROUTES) : {};
  const route = routes[name];
  if (!route) {
    log({ code: "unknown_route", status: 404, svc: name, path: target, hops: depth });
    return json(404, { error: "unknown path" });
  }
  // Split from unknown_route on purpose: a stale PROXY_ROUTES upstream looks identical otherwise.
  if (!route.paths?.includes(subpath)) {
    log({ code: "path_not_allowed", status: 404, svc: name, path: target, hops: depth });
    return json(404, { error: "unknown path" });
  }

  const headers = { "content-type": "application/json" };
  for (const [header, paramName] of Object.entries(route.headers ?? {})) {
    const value = params[paramName];
    if (!value) {
      log({ code: "credential_missing", status: 503, svc: name, param: paramName, hops: depth });
      return json(503, { error: `${name} upstream credential unavailable` });
    }
    headers[header] = value;
  }
  // Preserve the caller for upstream per-IP rate limits (CloudFront put the real client IP in
  // x-forwarded-for; without this every request rate-limits as one Lambda).
  headers["x-forwarded-for"] = event.headers?.["x-forwarded-for"] ?? "";

  const body = event.isBase64Encoded
    ? Buffer.from(event.body ?? "", "base64").toString("utf8")
    : (event.body ?? "");

  // Rethrown after logging: the throw is what keeps Errors a usable alarm signal.
  const started = Date.now();
  let upstream;
  try {
    upstream = await fetch(`${route.upstream}${subpath}`, {
      method: "POST",
      headers,
      body,
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch (err) {
    log({
      code: "upstream_failed",
      svc: name,
      path: target,
      ms: Date.now() - started,
      hops: depth,
      cause: err?.name ?? "Error",
    });
    throw err;
  }
  log({
    code: "proxied",
    status: upstream.status,
    svc: name,
    path: target,
    ms: Date.now() - started,
    hops: depth,
  });
  return {
    statusCode: upstream.status,
    headers: { "content-type": upstream.headers.get("content-type") ?? "application/json" },
    body: await upstream.text(),
  };
};
