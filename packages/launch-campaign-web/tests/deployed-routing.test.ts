// Deployed-runtime routing: every /api path must land in the backend (the API's JSON 404 for
// unknown routes), never in the Vite SPA. The simulated suite drives the real Lambda entry
// (src/api/lambda.ts) with API Gateway HTTP API payload v2 events, the exact shape the $default
// route delivers, so the hono/aws-lambda translation (path, query string, cookies) is what's
// under test. The live suite runs the same expectations against an actual deployment through the
// Vercel rewrite:
//   DEPLOYED_URL=https://... [DEPLOYED_BASIC_AUTH=user:pass] pnpm test
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { handler } from "../src/api/lambda"
import { TEST_SECRET } from "./helpers"

function expectBackendResponse(res: Response, body: string): void {
  expect(res.headers.get("content-type") ?? "").not.toContain("text/html")
  expect(body).not.toContain("<!doctype html>")
  expect(body).not.toContain('<div id="root">')
}

function runRoutingExpectations(request: (path: string, init?: RequestInit) => Promise<Response>) {
  it("GET /api/auth/get-session reaches Better Auth", async () => {
    const res = await request("/api/auth/get-session")
    expect(res.status).toBe(200)
    const body = await res.text()
    expectBackendResponse(res, body)
    expect(JSON.parse(body)).toBeNull()
  })

  it("GET /api/auth/callback/twitter keeps its query string and reaches Better Auth", async () => {
    const res = await request("/api/auth/callback/twitter?state=bogus-state&code=bogus-code", {
      redirect: "manual",
    })
    // Bogus state: better-auth answers with its error redirect, proving the
    // path AND query survived routing (a dropped query would 404 or 500).
    expect(res.status).toBe(302)
    expect(res.headers.get("location") ?? "").toContain("error")
    expectBackendResponse(res, await res.text())
  })

  it("GET /api/invite-visit/test-token parses the dynamic segment (unknown invite)", async () => {
    const res = await request("/api/invite-visit/test-token", { redirect: "manual" })
    expect(res.status).toBe(302)
    expect(res.headers.get("location")).toBeTruthy()
    expectBackendResponse(res, await res.text())
  })

  it("POST /api/actions/test-action routes the dynamic segment behind auth", async () => {
    const res = await request("/api/actions/test-action", { method: "POST" })
    expect(res.status).toBe(401)
    expectBackendResponse(res, await res.text())
  })

  it("GET /invite/<unknown> redirects to the site without tracking", async () => {
    const res = await request("/invite/test-token", { redirect: "manual" })
    expect(res.status).toBe(302)
    expect(res.headers.get("location")).toBeTruthy()
  })

  it("unknown /api routes get the API 404, not the SPA", async () => {
    const res = await request("/api/definitely-not-a-route")
    expect(res.status).toBe(404)
    const body = await res.text()
    expectBackendResponse(res, body)
    expect(res.headers.get("content-type") ?? "").toContain("json")
  })
}

interface LambdaResult {
  statusCode: number
  headers: Record<string, string>
  cookies?: string[]
  body?: string
  isBase64Encoded?: boolean
}

/** An API Gateway HTTP API payload v2 event, as the $default route hands it to the Lambda. */
function eventV2(
  path: string,
  init: { method?: string; body?: string; headers?: Record<string, string> } = {},
) {
  const url = new URL(path, "https://lcw-test.example")
  const method = init.method ?? "GET"
  return {
    version: "2.0",
    routeKey: "$default",
    rawPath: url.pathname,
    rawQueryString: url.search.slice(1),
    headers: { host: url.host, ...init.headers },
    requestContext: {
      accountId: "000000000000",
      apiId: "lcw-test",
      domainName: url.host,
      domainPrefix: "lcw-test",
      http: {
        method,
        path: url.pathname,
        protocol: "HTTP/1.1",
        sourceIp: "203.0.113.5",
        userAgent: "vitest",
      },
      requestId: "test-request",
      routeKey: "$default",
      stage: "$default",
      time: "",
      timeEpoch: 0,
    },
    body: init.body ?? null,
    isBase64Encoded: false,
  }
}

describe("deployed runtime (simulated API Gateway -> Lambda)", () => {
  beforeAll(() => {
    vi.stubEnv("BETTER_AUTH_SECRET", TEST_SECRET)
    vi.stubEnv("X_CLIENT_ID", "test-x-client-id")
    vi.stubEnv("X_CLIENT_SECRET", "test-x-client-secret")
    vi.stubEnv("SQLITE_PATH", ":memory:")
    vi.stubEnv("DATABASE_URL", "")
    vi.stubEnv("AWS_LAMBDA_FUNCTION_NAME", "")
    vi.stubEnv("CAMPAIGN_SECRETS_ARN", "")
    vi.stubEnv("CAMPAIGN_KMS_KEY_ID", "")
  })

  afterAll(() => {
    vi.unstubAllEnvs()
  })

  async function request(path: string, init: RequestInit = {}): Promise<Response> {
    const result = (await handler(
      eventV2(path, {
        method: init.method ?? undefined,
        body: typeof init.body === "string" ? init.body : undefined,
        headers: init.headers as Record<string, string> | undefined,
      }),
    )) as LambdaResult
    const body =
      result.isBase64Encoded && result.body
        ? Buffer.from(result.body, "base64")
        : (result.body ?? "")
    const headers = new Headers(result.headers)
    for (const cookie of result.cookies ?? []) headers.append("set-cookie", cookie)
    return new Response(body, { status: result.statusCode, headers })
  }

  runRoutingExpectations(request)

  it("a background self-invocation event takes the task branch, not the HTTP adapter", async () => {
    const result = await handler({
      lcwTask: "lcw.ensure-og-image",
      user: { id: "user-1", handle: null },
    })
    expect(result).toEqual({ ok: true })
  })
})

describe("warm-environment bootstrap retry", () => {
  afterAll(() => vi.unstubAllEnvs())

  it("a failed bootstrap is retried on the next invocation, not replayed from the cache", async () => {
    // Fresh module state (the suite above already booted the shared handler).
    vi.resetModules()
    const { handler: freshHandler } = await import("../src/api/lambda")

    // Looks deployed but is missing its secret: bootstrap throws.
    vi.stubEnv("AWS_LAMBDA_FUNCTION_NAME", "lcw-test-fn")
    vi.stubEnv("CAMPAIGN_SECRETS_ARN", "")
    await expect(freshHandler(eventV2("/api/auth/get-session"))).rejects.toThrow(
      /CAMPAIGN_SECRETS_ARN/,
    )

    // The transient condition clears; the same warm module must boot instead of
    // rethrowing the cached rejection.
    vi.stubEnv("AWS_LAMBDA_FUNCTION_NAME", "")
    vi.stubEnv("BETTER_AUTH_SECRET", TEST_SECRET)
    vi.stubEnv("X_CLIENT_ID", "test-x-client-id")
    vi.stubEnv("X_CLIENT_SECRET", "test-x-client-secret")
    vi.stubEnv("SQLITE_PATH", ":memory:")
    vi.stubEnv("DATABASE_URL", "")
    vi.stubEnv("CAMPAIGN_KMS_KEY_ID", "")
    const result = (await freshHandler(eventV2("/api/auth/get-session"))) as LambdaResult
    expect(result.statusCode).toBe(200)
  })
})

const deployedUrl = process.env.DEPLOYED_URL?.replace(/\/$/, "")
describe.skipIf(!deployedUrl)("deployed runtime (live)", () => {
  const basicAuth = process.env.DEPLOYED_BASIC_AUTH
  const headers: Record<string, string> = basicAuth
    ? { authorization: `Basic ${Buffer.from(basicAuth).toString("base64")}` }
    : {}
  runRoutingExpectations((path, init) =>
    fetch(`${deployedUrl}${path}`, { ...init, headers: { ...headers, ...init?.headers } }),
  )
})
