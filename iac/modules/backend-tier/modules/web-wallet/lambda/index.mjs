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

export const handler = async (event) => {
  if (event.headers?.["x-origin-verify"] !== process.env.ORIGIN_VERIFY) {
    return json(403, { error: "forbidden" });
  }
  if (event.requestContext?.http?.method !== "POST") {
    return json(405, { error: "method not allowed" });
  }

  const match = (event.rawPath ?? "").match(/^\/svc\/([a-z-]+)(\/.*)$/);
  if (!match) return json(404, { error: "unknown path" });
  const [, name, subpath] = match;

  const params = await loadBundle();
  const routes = params.PROXY_ROUTES ? JSON.parse(params.PROXY_ROUTES) : {};
  const route = routes[name];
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
      // Cross-origin reports use a cookie-free simple POST and need to read the acceptance status.
      ...(name === "usage" && subpath === "/error-reports"
        ? { "access-control-allow-origin": "*" }
        : {}),
    },
    body: await upstream.text(),
  };
};
