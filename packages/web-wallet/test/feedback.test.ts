import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({ url: "/svc/usage" as string | undefined, demo: false }))
const fireEvent = vi.hoisted(() => vi.fn())

vi.mock("../src/dev/demoFlag", () => ({ isDemoMode: () => state.demo }))
vi.mock("../src/lib/analytics", () => ({
  get analyticsUrl() {
    return state.url
  },
  appVersion: "0.0.0",
  fireEvent,
  reportId: () => "report",
}))

import { feedbackUnavailable, sendFeedback } from "../src/lib/feedback"

const payload = { kind: "bug" as const, text: "It broke" }

describe("sendFeedback", () => {
  const fetchMock = vi.fn()
  beforeEach(() => {
    state.url = "/svc/usage"
    state.demo = false
    fireEvent.mockReset()
    fetchMock.mockReset()
    vi.stubGlobal("fetch", fetchMock)
  })
  afterEach(() => vi.unstubAllGlobals())

  it("posts to the relay and reports success", async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 202 })
    await expect(sendFeedback(payload)).resolves.toEqual({ ok: true })
    expect(fetchMock).toHaveBeenCalledWith("/svc/usage/feedback", expect.anything())
    expect(fireEvent).not.toHaveBeenCalled()
  })

  it("is unavailable, and sends nothing, where no relay URL is baked in", async () => {
    state.url = ""
    expect(feedbackUnavailable()).toBe(true)
    await expect(sendFeedback(payload)).resolves.toEqual({ ok: false, reason: "unavailable" })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("carries the relay's status when it rejects", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 404 })
    await expect(sendFeedback(payload)).resolves.toEqual({
      ok: false,
      reason: "rejected",
      status: 404,
    })
    expect(fireEvent).toHaveBeenCalledWith(
      "action_failed",
      expect.objectContaining({
        action: "send_feedback",
        code: "relay_rejected",
        http_status: 404,
      }),
    )
  })

  it("reports a fetch that never answered as a network failure", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"))
    await expect(sendFeedback(payload)).resolves.toEqual({ ok: false, reason: "network" })
    expect(fireEvent).toHaveBeenCalledWith(
      "action_failed",
      expect.objectContaining({ action: "send_feedback", code: "relay_unreachable" }),
    )
  })

  it("stubs a success in demo mode without posting", async () => {
    state.demo = true
    state.url = ""
    expect(feedbackUnavailable()).toBe(false)
    await expect(sendFeedback(payload)).resolves.toEqual({ ok: true })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
