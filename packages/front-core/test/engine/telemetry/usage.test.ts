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
    })
  })
})
