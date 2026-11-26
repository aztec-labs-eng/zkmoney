/** A bug report's id names its network, and only that network's published list marks it fixed. */
import { Network } from "@obsidion/core/constants"
import { afterEach, describe, expect, it, vi } from "vitest"
import { fixedBugReports, sendBugReport } from "../../src/lib/feedback"

vi.hoisted(() => vi.stubEnv("VITE_ZKMONEY_API_URL", "/svc/usage"))

afterEach(() => vi.unstubAllGlobals())

const signal = new AbortController().signal
const analytics = { reportId: () => "report-1" }
const demo = { active: () => false }

describe("sendBugReport", () => {
  type Body = { bug_report_id?: string; text?: string }

  it("sends a report under a new id that names its network, and returns it once accepted", async () => {
    const bodies: Body[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: { body: string }) => {
        bodies.push(JSON.parse(init.body) as Body)
        return new Response(null, { status: bodies.length === 2 ? 502 : 204 })
      }),
    )
    const report = await sendBugReport("Balance not updating", analytics, demo, Network.TESTNET)
    expect(report?.id).toMatch(/^bug-staging-[0-9a-f]{24}$/)
    expect(bodies[0]!.bug_report_id).toBe(report?.id)
    expect(
      await sendBugReport("Balance not updating", analytics, demo, Network.TESTNET),
    ).toBeUndefined()
    expect(bodies[1]!.bug_report_id).not.toBe(report?.id)
    const mainnet = await sendBugReport("Balance not updating", analytics, demo, Network.MAINNET)
    expect(mainnet?.id).toMatch(/^bug-mainnet-[0-9a-f]{24}$/)
  })

  it("returns the text the email carried, so the device keeps what the team received", async () => {
    const bodies: Body[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: { body: string }) => {
        bodies.push(JSON.parse(init.body) as Body)
        return new Response(null, { status: 204 })
      }),
    )
    const report = await sendBugReport(`  ${"x".repeat(5_000)}\n`, analytics, demo, Network.TESTNET)
    expect(report?.text).toBe(bodies[0]!.text)
    expect(report?.text).toHaveLength(4_096)
  })
})

describe("fixedBugReports", () => {
  it("reads the list CI publishes for its network", async () => {
    const published = { "bug-staging-0123456789abcdef01234567": "2026-11-20T10:00:00.000Z" }
    const urls: string[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        urls.push(url)
        return Response.json(published)
      }),
    )
    expect(await fixedBugReports(demo, Network.TESTNET)(signal)).toEqual(published)
    await fixedBugReports(demo, Network.MAINNET)(signal)
    // The branch and files the workflow writes (.github/scripts/publish-fixed-bug-reports.mjs).
    expect(urls).toEqual([
      "https://raw.githubusercontent.com/aztec-labs-eng/zkmoney-public/fixed-bug-reports/staging.json",
      "https://raw.githubusercontent.com/aztec-labs-eng/zkmoney-public/fixed-bug-reports/mainnet.json",
    ])
  })

  it("finds no fix before CI first publishes, and fails on any other refusal", async () => {
    let status = 404
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("Not Found", { status })),
    )
    expect(await fixedBugReports(demo, Network.TESTNET)(signal)).toEqual({})
    status = 503
    await expect(fixedBugReports(demo, Network.TESTNET)(signal)).rejects.toMatchObject({
      code: "unknown",
    })
  })
})
