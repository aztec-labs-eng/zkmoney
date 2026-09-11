import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs"
import { createServer } from "node:https"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { chromium } from "@playwright/test"
import { createConsoleApp, type AuditEvent } from "../../backend/cloud-console-api/src/server.ts"
import { Sessions } from "../../backend/cloud-console-api/src/auth/session.ts"
import {
  googleFixture,
  memoryTransactions,
} from "../../backend/cloud-console-api/test/authFixture.ts"
import { ConsoleError } from "../../backend/cloud-console-api/src/sources/types.ts"
import { errorReportsDescriptor } from "../../backend/cloud-console-api/src/sources/errorReports.ts"
import type { CloudConsoleErrorReportDetail } from "@obsidion/core/types"

const certificateDir = mkdtempSync(join(tmpdir(), "cloud-console-https-"))
const outputDir = fileURLToPath(new URL("../test-results/api-smoke/", import.meta.url))
mkdirSync(outputDir, { recursive: true })
execFileSync(
  "openssl",
  [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    join(certificateDir, "key.pem"),
    "-out",
    join(certificateDir, "cert.pem"),
    "-subj",
    "/CN=127.0.0.1",
    "-addext",
    "subjectAltName=IP:127.0.0.1",
    "-days",
    "1",
  ],
  { stdio: "ignore" },
)

let app: ReturnType<typeof createConsoleApp>
let google: Awaited<ReturnType<typeof googleFixture>>
let denied = false
const server = createServer(
  {
    key: readFileSync(join(certificateDir, "key.pem")),
    cert: readFileSync(join(certificateDir, "cert.pem")),
  },
  (request, response) => {
    if (request.url?.startsWith("/_fixture/authorize?")) {
      const callback = google.authorize(origin + request.url, denied ? { hd: "other.example" } : {})
      response.writeHead(302, { location: callback }).end()
    } else app(request, response)
  },
)
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
const address = server.address()
assert(address && typeof address === "object")
const origin = `https://127.0.0.1:${address.port}`
google = await googleFixture(origin)
const audits: AuditEvent[] = []
const cutoff = new Date().toISOString()
const metadata = { asOf: cutoff, fetchedAt: cutoff, status: "complete" as const }
const records = new Map<string, CloudConsoleErrorReportDetail>(
  ["staging", "production"].map((environment) => [
    environment,
    {
      environment,
      sourceId: "error-reports",
      id: "9223372036854775807",
      timestamp: cutoff,
      kind: "error-report",
      title: `${environment} integrated API record`,
      message: "Literal integration search",
      detail: "<script>window.executed=true</script>\nOriginal stack",
      context: null,
      platform: "web-wallet",
      appVersion: "0123456789012345678901234567890123456789",
      metadata: {
        sessionId: "synthetic-report-stream",
        userAgent: "synthetic-browser",
        reportEnvironment: environment,
      },
    },
  ]),
)
app = createConsoleApp({
  origin,
  sessions: new Sessions(origin, [{ id: "fixture", key: randomBytes(32) }]),
  login: {
    async begin(returnTo) {
      const started = await google.login.begin(returnTo)
      return { ...started, url: new URL("/_fixture/authorize" + started.url.search, origin) }
    },
    complete: (...args) => google.login.complete(...args),
  },
  transactions: memoryTransactions(),
  staticDir: fileURLToPath(new URL("../dist/", import.meta.url)),
  audit: (event) => audits.push(event),
  registry: {
    async environments() {
      return [...records.keys()].map((id) => ({
        id,
        label: id === "staging" ? "Staging" : "Production",
        availability: "ready",
        sources: [errorReportsDescriptor],
      }))
    },
    sources(environment) {
      if (!records.has(environment)) throw new ConsoleError("not_found", 404)
      return [errorReportsDescriptor]
    },
    async use(environment, sourceId, operation) {
      const record = records.get(environment)
      if (!record || sourceId !== "error-reports") throw new ConsoleError("not_found", 404)
      return operation({
        descriptor: errorReportsDescriptor,
        async list(query) {
          const { detail: _detail, metadata: _metadata, ...item } = record
          return {
            ...metadata,
            items: !query.search || record.message.includes(query.search) ? [item] : [],
          }
        },
        async get(id) {
          return id === record.id ? record : null
        },
        async summarize(query) {
          const count = !query.search || record.message.includes(query.search) ? "1" : "0"
          return {
            ...metadata,
            environment,
            sourceId,
            submissions: count,
            daily: [{ date: cutoff.slice(0, 10), submissions: count }],
            contexts: [{ context: null, submissions: count }],
          }
        },
      })
    },
  },
})
const browser = await chromium.launch({ headless: true })
const context = await browser.newContext({
  ignoreHTTPSErrors: true,
  viewport: { width: 1440, height: 1000 },
})
const page = await context.newPage()
const errors: string[] = []
page.on("pageerror", (error) => errors.push(error.message))
page.on("console", (message) => {
  if (message.text().includes("Content Security Policy")) errors.push("csp_violation")
})
await context.route("**/*", async (route) => {
  if (new URL(route.request().url()).origin !== origin) {
    errors.push("unexpected_external_request")
    await route.abort()
  } else await route.continue()
})
try {
  const response = await page.goto(`${origin}/environments/staging/reports/error-reports`)
  assert.equal(response?.headers()["cache-control"], "no-store")
  assert(response?.headers()["content-security-policy"].includes("script-src 'self'"))
  await page.getByRole("button", { name: "Continue with Google" }).click()
  await page.getByRole("button", { name: "staging integrated API record", exact: true }).waitFor()
  const session = (await context.cookies(origin)).find(
    (cookie) => cookie.name === "__Host-cloud-console-session",
  )
  assert(
    session &&
      session.secure &&
      session.httpOnly &&
      session.sameSite === "Lax" &&
      session.domain === "127.0.0.1",
  )
  await page.getByLabel("Search title or message").fill("Literal integration")
  await page.getByRole("button", { name: "Apply filters" }).click()
  await page.getByRole("button", { name: "staging integrated API record", exact: true }).waitFor()
  await page.getByLabel("Environment", { exact: true }).selectOption("production")
  await page.getByRole("button", { name: "production integrated API record", exact: true }).click()
  await page.getByRole("tab", { name: "Diagnostics", exact: true }).click()
  await page.getByRole("tabpanel", { name: "Diagnostics" }).locator("pre").waitFor()
  assert.equal(
    await page.getByRole("tabpanel", { name: "Diagnostics" }).locator("pre").textContent(),
    "<script>window.executed=true</script>\nOriginal stack",
  )
  assert.equal(
    (await context.cookies(origin)).find((cookie) => cookie.name === session.name)?.value,
    session.value,
  )
  assert.equal(
    await page.evaluate(() => (window as unknown as { executed?: boolean }).executed),
    undefined,
  )
  await page.screenshot({ path: join(outputDir, "integrated-details.png"), fullPage: true })
  await page.getByLabel("Account menu").click()
  await page.getByRole("button", { name: "Sign out", exact: true }).click()
  await page.getByRole("heading", { name: "Signed out", exact: true }).waitFor()
  assert(!(await context.cookies(origin)).some((cookie) => cookie.name === session.name))
  denied = true
  await page.getByRole("button", { name: "Continue with Google" }).click()
  await page.getByRole("heading", { name: "Access denied", exact: true }).waitFor()
  assert(!(await context.cookies(origin)).some((cookie) => cookie.name === session.name))
  assert.equal(errors.length, 0)
  const audit = JSON.stringify(audits)
  for (const secret of [
    "Literal integration",
    "Original stack",
    "synthetic-report-stream",
    session.value,
  ])
    assert(!audit.includes(secret))
  for (const action of ["login", "callback", "search", "summary", "detail", "logout"])
    assert(audits.some((event) => event.action === action && event.outcome === "ok"))
  console.log(
    "PASS HTTPS UI/API: signed-token fixture login, secure session, CSRF search/summary, environment switch, inert detail, logout, domain denial and sanitized audit",
  )
} catch (error) {
  await page
    .screenshot({ path: join(outputDir, "failure.png"), fullPage: true })
    .catch(() => undefined)
  throw error
} finally {
  await browser.close()
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  )
  rmSync(certificateDir, { recursive: true, force: true })
}
