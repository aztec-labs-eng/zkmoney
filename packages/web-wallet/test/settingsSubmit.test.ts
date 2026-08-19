import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("../src/config/env", () => ({
  getConfig: () => ({ network: "testnet" }),
}))
vi.mock("../src/features/identity/walletIdentity", () => ({
  loadWalletIdentity: () => ({
    handle: "honktheg00se",
    address: `0x${"ab".repeat(32)}`,
    claimedAt: 1,
  }),
}))
vi.mock("../src/lib/analytics", () => ({
  analyticsUrl: "https://ingest.test",
  appVersion: "test-build",
  sessionId: () => "sid-1",
}))

import {
  buildBugReportPayload,
  buildFeedbackPayload,
  submitBugReport,
  submitFeedback,
  validateAttachment,
} from "../src/features/settings/submit"

const fetchMock = vi.fn()

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal("fetch", fetchMock)
  vi.stubGlobal("navigator", { userAgent: "TestAgent/1.0" })
})

describe("feedback payload", () => {
  it("carries the rating and comment under the feedback context", () => {
    const payload = buildFeedbackPayload({ rating: "good", comment: " love it " })
    expect(payload).toMatchObject({
      title: "User feedback",
      message: "love it",
      detail: "rating: good",
      context: "feedback",
      session_id: "sid-1",
      platform: "web",
      app_version: "test-build",
    })
  })

  it("text-only feedback records no rating", () => {
    expect(buildFeedbackPayload({ rating: null, comment: "just text" }).detail).toBe("rating: none")
  })
})

describe("bug report payload", () => {
  it("silently attaches version, network, tag, address and user agent — nothing else", () => {
    const payload = buildBugReportPayload({ description: "Balance not updating" })
    expect(payload.context).toBe("bug-report")
    expect(payload.message).toBe("Balance not updating")
    const detail = JSON.parse(payload.detail!)
    expect(detail).toEqual({
      app_version: "test-build",
      network: "testnet",
      tag: "@honktheg00se",
      l2_address: `0x${"ab".repeat(32)}`,
      user_agent: "TestAgent/1.0",
    })
  })

  it("includes attachment metadata (not bytes) when a file is picked", () => {
    const payload = buildBugReportPayload({
      description: "d",
      attachment: { name: "shot.png", type: "image/png", size: 1234 },
    })
    expect(JSON.parse(payload.detail!).attachment).toEqual({
      name: "shot.png",
      type: "image/png",
      size: 1234,
    })
  })
})

describe("submission", () => {
  it("POSTs feedback to /error-reports and reports success", async () => {
    fetchMock.mockResolvedValue({ ok: true })
    await expect(submitFeedback({ rating: "bad", comment: "" })).resolves.toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe("https://ingest.test/error-reports")
    expect(JSON.parse(init.body).message).toBe("(no comment)")
  })

  it("a failed POST reports failure without throwing", async () => {
    fetchMock.mockRejectedValue(new Error("offline"))
    await expect(submitFeedback({ rating: "good", comment: "x" })).resolves.toBe(false)
  })

  it("bug report succeeds even when the attachment upload fails", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("/error-reports")) return { ok: true }
      throw new Error("no attachment endpoint yet")
    })
    const file = new File([new Uint8Array(10)], "shot.png", { type: "image/png" })
    await expect(submitBugReport({ description: "d", attachment: file })).resolves.toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[1][0]).toBe("https://ingest.test/bug-attachments")
  })
})

describe("attachment validation", () => {
  it("accepts images within the size cap", () => {
    expect(validateAttachment({ type: "image/png", size: 1024 })).toBeNull()
  })
  it("rejects non-images and oversize files", () => {
    expect(validateAttachment({ type: "application/pdf", size: 10 })).toMatch(/images/)
    expect(validateAttachment({ type: "image/png", size: 6 * 1024 * 1024 })).toMatch(/5 MB/)
  })
})
