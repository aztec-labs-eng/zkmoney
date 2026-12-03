import { ERROR_REPORT_MAX_FRAMES } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  createUsage,
  reportedErrorLines,
  scrubReportText,
} from "../../../src/engine/telemetry/usage"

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

describe("a report's error text", () => {
  /** `depth` errors, each the cause of the one before, named and worded by their depth. */
  const chain = (depth: number, words = (i: number) => `failure ${i}`) => {
    let error: Error | undefined
    for (let i = depth - 1; i >= 0; i--) {
      error = Object.assign(new Error(words(i), { cause: error }), {
        name: `Error${"ABCDEFGHIJ"[i]}`,
      })
    }
    return error!
  }

  async function sentMessage(error: Error): Promise<string> {
    const sent = posts()
    await consentedUsage().report({
      title: "t",
      message: "m",
      error,
      origin: "https://wallet.example",
    })
    return JSON.parse(sent[0]!.init.body as string).message
  }

  it("sends the name and message of each error its error wraps, five deep, as lines of its message", async () => {
    const fiveDeep = [
      "failure 0",
      ...[1, 2, 3, 4, 5].map((i) => `Caused by: Error${"ABCDEFGHIJ"[i]}: failure ${i}`),
    ]
    expect((await sentMessage(chain(8))).split("\n")).toEqual(fiveDeep)
  })

  it("cuts each line to 512 characters and every line together to 2048", async () => {
    const lines = (await sentMessage(chain(6, () => "word ".repeat(200)))).split("\n")
    expect(Math.max(...lines.map((line) => line.length))).toBe(512)
    expect(lines.join("\n").length).toBeLessThanOrEqual(2_048)
    expect(
      reportedErrorLines(chain(6, () => "word ".repeat(200))).join("\n").length,
    ).toBeLessThanOrEqual(2_048)
  })

  it.each<[string, () => Error, string[]]>([
    [
      "an error and the one it wraps",
      () => chain(2),
      ["ErrorA: failure 0", "Caused by: ErrorB: failure 1"],
    ],
    [
      "a WalletError, by its code and detail",
      () => new WalletError("operation.running", "operation 7"),
      ["WalletError: operation.running: operation 7"],
    ],
  ])("names %s, the error first", (_case, error, lines) => {
    expect(reportedErrorLines(error())).toEqual(lines)
  })

  const bytes = Buffer.from(Uint8Array.from({ length: 32 }, (_, i) => (i * 37 + 11) & 0xff))
  it.each<[string, string, string]>([
    ...(["hex", "base64", "base64url"] as const).map((form): [string, string, string] => [
      `a key in ${form}`,
      `key ${bytes.toString(form)} refused`,
      "key [token] refused",
    ]),
    [
      "an id the analytics scrub keeps",
      "operation 12345678-d584-4270-9aa2-123456789abc is running",
      "operation [token] is running",
    ],
    [
      "an address and a URL, under their own labels",
      `sent to 0x${"ab12".repeat(10)} at https://rpc.example/v2/KEY`,
      "sent to [hex] at [url]",
    ],
    [
      "a URL whose host or path could be a token, whole",
      "fetch https://rpc1234567890123.example/private/alice?key=s3cr3tKey9876543210 failed",
      "fetch [url] failed",
    ],
    ...[
      "Unknown failure",
      "ContractFunctionExecutionError: the contract function reverted",
      "Request failed with status 503 after 30s",
      "reverted with selector 0x12345678",
    ].map((kept): [string, string, string] => [`words that name the failure: ${kept}`, kept, kept]),
  ])("scrubs %s for a report", (_case, text, scrubbed) => {
    expect(scrubReportText(text)).toBe(scrubbed)
  })
})
