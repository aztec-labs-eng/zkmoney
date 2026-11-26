/** A bug report's id names its network, and only that network's published list marks it fixed. */
import { afterEach, describe, expect, it, vi } from "vitest"
import { fixedBugReports, sendBugReport } from "../../src/lib/feedback"

vi.hoisted(() => vi.stubEnv("VITE_ZKMONEY_API_URL", "/svc/usage"))

afterEach(() => vi.unstubAllGlobals())

const signal = new AbortController().signal
const analytics = { reportId: () => "report-1" }
const demo = { active: () => false }

describe("sendBugReport", () => {
  it("sends a report under a new id that names this build's network, and returns it once accepted", async () => {
    const bodies: { bug_report_id?: string }[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: { body: string }) => {
        bodies.push(JSON.parse(init.body) as { bug_report_id?: string })
        return new Response(null, { status: bodies.length === 1 ? 204 : 502 })
      }),
    )
    const id = await sendBugReport("Balance not updating", analytics, demo)
    expect(id).toMatch(/^bug-staging-[0-9a-f]{24}$/)
    expect(bodies[0]!.bug_report_id).toBe(id)
    expect(await sendBugReport("Balance not updating", analytics, demo)).toBeUndefined()
    expect(bodies[1]!.bug_report_id).not.toBe(id)
  })
})

describe("fixedBugReports", () => {
  const listed = "bug-staging-0123456789abcdef01234567"
  const open = "bug-staging-89abcdef0123456789abcdef"

  it("reads the list CI publishes for this network and returns the listed ids with when", async () => {
    const urls: string[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        urls.push(url)
        return Response.json({
          [listed]: "2026-11-20T10:00:00.000Z",
          "bug-staging-ffffffffffffffffffffffff": "2026-11-21T10:00:00.000Z",
        })
      }),
    )
    expect(await fixedBugReports(demo)([listed, open], signal)).toEqual([
      { id: listed, fixedAt: Date.parse("2026-11-20T10:00:00.000Z") },
    ])
    // The branch and file the workflow writes (.github/scripts/publish-fixed-bug-reports.mjs).
    expect(urls).toEqual([
      "https://raw.githubusercontent.com/aztec-labs-eng/zkmoney-public/fixed-bug-reports/staging.json",
    ])
  })

  it("finds no fix before CI first publishes, and fails on any other refusal", async () => {
    let status = 404
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("Not Found", { status })),
    )
    expect(await fixedBugReports(demo)([listed], signal)).toEqual([])
    status = 503
    await expect(fixedBugReports(demo)([listed], signal)).rejects.toMatchObject({ code: "unknown" })
  })
})
