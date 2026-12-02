import { ERROR_REPORT_MAX_FRAMES } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import { afterEach, describe, expect, it, vi } from "vitest"
import { createUsage } from "../../../src/engine/telemetry/usage"

afterEach(() => vi.unstubAllGlobals())

const URL = "https://wallet.example/svc/usage"

function posts() {
  const sent: { url: string; init: RequestInit }[] = []
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    sent.push({ url, init })
    return Promise.resolve(new Response(null, { status: 204 }))
  })
  return sent
}

function consentedUsage() {
  const usage = createUsage({
    target: { url: URL, platform: "web", signupPlatform: "web-signup", appVersion: "1" },
    live: () => true,
    baseId: () => "6f1c2a9e-3b4d-4e5f-8a7b-9c0d1e2f3a4b",
  })
  usage.bindConsent(() => true)
  return usage
}

describe("createUsage", () => {
  it("posts an event as text/plain JSON, so a post from another origin is a simple request", () => {
    const sent = posts()
    consentedUsage().event("retry_clicked", { flow: "send" })
    expect(sent).toHaveLength(1)
    expect(sent[0].url).toBe(`${URL}/events`)
    expect(sent[0].init.headers).toEqual({ "content-type": "text/plain" })
    expect(JSON.parse(sent[0].init.body as string)).toMatchObject({
      event: "retry_clicked",
      platform: "web",
      app_version: "1",
      props: { flow: "send" },
    })
  })

  it("posts a report as text/plain JSON", async () => {
    const sent = posts()
    const report = {
      title: "Send failed",
      message: "The network timed out",
      origin: "https://wallet.example",
      diagnostics: { version: 1, reference: "ABCD-2345", device: { maxTouchPoints: 5 } },
    }
    const accepted = await consentedUsage().report(report)
    expect(accepted).toBe(true)
    expect(sent).toHaveLength(1)
    expect(sent[0].url).toBe(`${URL}/error-reports`)
    expect(sent[0].init.headers).toEqual({ "content-type": "text/plain" })
    expect(JSON.parse(sent[0].init.body as string)).toMatchObject({
      title: report.title,
      message: report.message,
      platform: "web",
      app_version: "1",
      diagnostics: report.diagnostics,
    })
  })

  it("sends a report with no analytics answer, under the report id and never the analytics id", async () => {
    const sent = posts()
    const usage = createUsage({
      target: { url: URL, platform: "web", signupPlatform: "web-signup", appVersion: "1" },
      live: () => true,
      baseId: () => "6f1c2a9e-3b4d-4e5f-8a7b-9c0d1e2f3a4b",
    })

    expect(await usage.report({ title: "t", message: "m", origin: "https://wallet.example" })).toBe(
      true,
    )
    const body = JSON.parse(sent[0].init.body as string)
    expect(body.session_id).toBe(usage.reportId())
    expect(body.session_id).not.toBe(usage.sessionId())
  })

  it("sends the frames of each error a report's error wraps after its own", async () => {
    const sent = posts()
    const thrown = (error: Error, fn: string) =>
      Object.assign(error, {
        stack: `Error\n    at ${fn} (https://wallet.example/assets/${fn}.js:1:1)`,
      })
    const closed = thrown(new Error("closed"), "read")
    const down = thrown(new Error("down", { cause: closed }), "fetchNode")
    const failed = thrown(
      new WalletError("identity.logoutFailed", undefined, { cause: down }),
      "logout",
    )
    await consentedUsage().report({
      title: "t",
      message: "m",
      error: failed,
      origin: "https://wallet.example",
    })
    const { frames } = JSON.parse(sent[0].init.body as string) as { frames: { function: string }[] }
    expect(frames.map((frame) => frame.function)).toEqual(["logout", "fetchNode", "read"])
  })

  it("sends no more frames than the error-report API takes, and each stack keeps its throw", async () => {
    const sent = posts()
    const deep = (error: Error, fn: string) =>
      Object.assign(error, {
        stack: [
          "Error",
          ...Array.from(
            { length: 60 },
            (_, n) => `    at ${fn}${n} (https://wallet.example/assets/${fn}.js:${n + 1}:1)`,
          ),
        ].join("\n"),
      })
    const cause = deep(new Error("down"), "cause")
    const failed = deep(new Error("failed", { cause }), "wrapper")
    await consentedUsage().report({
      title: "t",
      message: "m",
      error: failed,
      origin: "https://wallet.example",
    })
    const { frames } = JSON.parse(sent[0].init.body as string) as { frames: { function: string }[] }
    const sentFunctions = frames.map((frame) => frame.function)
    expect(sentFunctions.length).toBeLessThanOrEqual(ERROR_REPORT_MAX_FRAMES)
    expect(sentFunctions).toContain("wrapper0")
    expect(sentFunctions).toContain("cause0")
  })
})
