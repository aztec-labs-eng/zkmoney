import crypto from "node:crypto"
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { readFileSync } from "node:fs"
import vm from "node:vm"
import { afterEach, describe, expect, it, vi } from "vitest"
import { metricsBaseUrl, ping } from "../src/lib/metrics"
import { sendCampaignErrorReport } from "../src/lib/errorReport"

const edgeSource = readFileSync(
  new URL(
    "../../../iac/modules/app-tier/modules/web-wallet/function/viewer-request.js",
    import.meta.url,
  ),
  "utf8",
)
const proxySource = readFileSync(
  new URL("../../../iac/modules/app-tier/modules/web-wallet/lambda/index.mjs", import.meta.url),
  "utf8",
)
const browserFetch = globalThis.fetch
let server: Server | undefined

afterEach(async () => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()))
  server = undefined
})

describe.each([
  ["staging", "https://launch.staging.zk.money", "wallet.staging.zk.money"],
  ["staging", "https://launch-pr-976.preview.zk.money", "wallet.staging.zk.money"],
  ["production", "https://launch.zk.money", "wallet.zk.money"],
])("campaign delivery: %s from %s", (environment, origin, hostname) => {
  it("delivers credential-free campaign events and reports through the gated edge and keyed proxy", async () => {
    vi.stubEnv("DEV", false)
    vi.stubEnv("VITE_METRICS_ENVIRONMENT", environment)
    vi.stubEnv("VITE_ZKMONEY_API_URL", "")
    const ingestKey = `${environment}-server-only-ingest-key`
    const received: { path: string; body: Record<string, unknown> }[] = []
    // The ingest fixture accepts only the key injected by the real proxy handler.
    server = createServer(async (req, res) => {
      if (req.headers["x-metrics-key"] !== ingestKey) {
        res.writeHead(401).end()
        return
      }
      expect(req.headers.authorization).toBeUndefined()
      expect(req.headers.cookie).toBeUndefined()
      expect(req.headers["content-type"]).toBe("application/json")
      expect(req.headers["x-obsidion-viewer-ip"]).toBe("203.0.113.7")
      let body = ""
      for await (const chunk of req) body += chunk
      received.push({ path: req.url!, body: JSON.parse(body) })
      res.writeHead(204).end()
    })
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve))
    const upstream = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const params: Record<string, string> = {
      PROXY_ROUTES: JSON.stringify({
        usage: {
          upstream,
          paths: ["/events", "/error-reports"],
          headers: { "x-metrics-key": "ZKMONEY_METRICS_KEY" },
        },
      }),
      ZKMONEY_METRICS_KEY: ingestKey,
    }
    // Render the deployed code; only the CloudFront KVS and SSM services are fixtures.
    const edge = vm.runInNewContext(
      edgeSource
        .replace("import cf from 'cloudfront';", "")
        .replace("import crypto from 'crypto';", "")
        .replace("${wallet_hostname}", hostname)
        .replace("${canonical_hostname}", hostname)
        .replace("${basic_auth_required}", "true") + "\nhandler",
      {
        crypto,
        cf: { kvs: () => ({ exists: async () => true, get: async () => "Basic fixture" }) },
      },
    )
    const proxy = vm.runInNewContext(
      proxySource
        .replace(/import .* from "@aws-sdk\/client-ssm";/, "")
        .replace("export const handler", "const handler") + "\nhandler",
      {
        SSMClient: class {
          async send() {
            return {
              Parameters: Object.entries(params).map(([Name, Value]) => ({
                Name: `/test/${Name}`,
                Value,
              })),
            }
          }
        },
        GetParametersByPathCommand: class {},
        process: { env: { SECRETS_PATH: "/test/", ORIGIN_VERIFY: "cloudfront-only" } },
        fetch: browserFetch,
        Buffer,
        AbortSignal,
      },
    )
    const request = (path: string, method = "POST", host = hostname) => ({
      viewer: { ip: "203.0.113.7" },
      request: {
        uri: path,
        method,
        headers: { host: { value: host }, origin: { value: origin } },
        cookies: {},
      },
    })
    // The old failure remains observable for reads and preview-host ingestion; pages stay gated.
    for (const input of [
      request("/", "GET"),
      request("/svc/usage/events", "HEAD"),
      request("/", "GET", "wallet-pr-976.staging.zk.money"),
      request("/svc/usage/events", "POST", "wallet-pr-976.staging.zk.money"),
    ]) {
      const result = await edge(input)
      expect(result.statusCode).toBe(401)
      expect(result.headers["www-authenticate"].value).toBe('Basic realm="zk.money wallet"')
    }
    // Direct calls to the Lambda still fail without CloudFront's origin credential.
    expect(
      (
        await proxy({
          rawPath: "/svc/usage/events",
          headers: {},
          requestContext: { http: { method: "POST" } },
        })
      ).statusCode,
    ).toBe(403)

    const deliveries: Promise<Response>[] = []
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      const delivery = (async () => {
        expect(url.startsWith(metricsBaseUrl() + "/")).toBe(true)
        expect(new URL(url).hostname).toBe(hostname)
        expect(init.method).toBe("POST")
        expect(init.mode).toBe("cors")
        expect(init.credentials).toBe("omit")
        expect(init.keepalive).toBe(true)
        expect(init.headers).toEqual({ "content-type": "text/plain" })
        expect(String(init.body)).not.toContain(ingestKey)
        const forwarded = await edge(request(new URL(url).pathname, init.method))
        expect(forwarded.statusCode).toBeUndefined()
        const response = await proxy({
          rawPath: forwarded.uri,
          headers: {
            "x-origin-verify": "cloudfront-only",
            "x-forwarded-for": "192.0.2.1",
            "x-obsidion-viewer-ip": forwarded.headers["x-obsidion-viewer-ip"].value,
            origin,
          },
          requestContext: { http: { method: forwarded.method } },
          body: init.body,
        })
        expect(response.statusCode).toBe(204)
        expect(response.headers["access-control-allow-origin"]).toBe("*")
        return new Response(null, { status: response.statusCode, headers: response.headers })
      })()
      deliveries.push(delivery)
      return delivery
    })
    ping("campaign_landing_view", { source: "direct", page: "landing" })
    sendCampaignErrorReport({ context: "campaign:reserve", title: "Delivery test", error: "test" })
    expect((await Promise.all(deliveries)).map((response) => response.status)).toEqual([204, 204])
    expect(received).toHaveLength(2)
    expect(received.find((r) => r.path === "/events")!.body).toEqual({
      event: "campaign_landing_view",
      platform: "campaign-web",
      app_version: "1",
      props: { source: "direct", page: "landing" },
    })
    expect(received.find((r) => r.path === "/error-reports")!.body).toMatchObject({
      title: "Delivery test",
      context: "campaign:reserve",
      platform: "campaign-web",
      app_version: "1",
    })
  })
})
