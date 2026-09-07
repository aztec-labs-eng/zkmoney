import { strict as assert } from "node:assert"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { runInNewContext } from "node:vm"

// Execute the deployed handler with in-memory SSM and HTTP transports.
const source = readFileSync(
  new URL("../../iac/modules/backend-tier/modules/web-wallet/lambda/index.mjs", import.meta.url),
  "utf8",
)
  .replace(/^import .*from "@aws-sdk\/client-ssm";$/m, "")
  .replace("export const handler =", "globalThis.handler =")

test("cross-origin senders can read a report receipt without exposing other proxy responses", async () => {
  const prefix = "/obsidion/staging/web-wallet/"
  const values = {
    ZKMONEY_METRICS_KEY: "staging-key",
    PROXY_ROUTES: JSON.stringify({
      usage: {
        upstream: "https://api.staging.zk.money/v1/usage",
        paths: ["/events", "/error-reports"],
        headers: { "x-metrics-key": "ZKMONEY_METRICS_KEY" },
      },
    }),
  }
  const calls = []
  const context = {
    SSMClient: class {
      async send() {
        return {
          Parameters: Object.entries(values).map(([Name, Value]) => ({
            Name: prefix + Name,
            Value,
          })),
        }
      }
    },
    GetParametersByPathCommand: class {},
    process: { env: { SECRETS_PATH: prefix, ORIGIN_VERIFY: "edge" } },
    AbortSignal,
    Buffer,
    fetch: async (url, init) => {
      calls.push({ url, init })
      return { status: 201, headers: new Headers(), text: async () => '{"ok":true}' }
    },
  }
  runInNewContext(source, context)
  const event = {
    headers: { "x-origin-verify": "edge" },
    requestContext: { http: { method: "POST" } },
    body: "{}",
  }
  const report = await context.handler({ ...event, rawPath: "/svc/usage/error-reports" })
  assert.equal(report.headers["access-control-allow-origin"], "*")
  assert.equal(report.statusCode, 201)
  const ping = await context.handler({ ...event, rawPath: "/svc/usage/events" })
  assert.equal(ping.headers["access-control-allow-origin"], undefined)
  assert.equal(calls[0].url, "https://api.staging.zk.money/v1/usage/error-reports")
  assert.equal(calls[0].init.headers["x-metrics-key"], "staging-key")
})
