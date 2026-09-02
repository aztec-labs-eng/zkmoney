/**
 * XmtpSenderAdapter — thin typed forwarder over XmtpClientManager so it
 * conforms to IXmtpSender. Tests confirm the two methods forward verbatim
 * and that thrown errors propagate (the broadcaster converts them to
 * `failed` status, not the adapter).
 */

import { describe, expect, it, vi } from "vitest"

import { createXmtpSenderAdapter } from "../../../src/backend/xmtp/XmtpSenderAdapter"

type FakeManager = {
  canMessage: ReturnType<typeof vi.fn>
  sendRequest: ReturnType<typeof vi.fn>
}

function makeFakeManager(): FakeManager {
  return {
    canMessage: vi.fn(),
    sendRequest: vi.fn(),
  }
}

describe("createXmtpSenderAdapter", () => {
  it("forwards canMessage and returns the manager's map verbatim", async () => {
    const manager = makeFakeManager()
    manager.canMessage.mockResolvedValue({ "0xabc": true, "0xdef": false })

    const adapter = createXmtpSenderAdapter(manager as never)
    const result = await adapter.canMessage(["0xabc", "0xdef"])

    expect(result).toEqual({ "0xabc": true, "0xdef": false })
    expect(manager.canMessage).toHaveBeenCalledTimes(1)
    expect(manager.canMessage).toHaveBeenCalledWith(["0xabc", "0xdef"])
  })

  it("forwards sendRequest args and returns the manager's message id", async () => {
    const manager = makeFakeManager()
    manager.sendRequest.mockResolvedValue("msg-123")

    const adapter = createXmtpSenderAdapter(manager as never)
    const content = { type: "fake-content" } as never
    const result = await adapter.sendRequest("0xabc", content)

    expect(result).toBe("msg-123")
    expect(manager.sendRequest).toHaveBeenCalledWith("0xabc", content)
  })

  it("re-throws canMessage errors so the broadcaster can map them to failed", async () => {
    const manager = makeFakeManager()
    const boom = new Error("client not ready")
    manager.canMessage.mockRejectedValue(boom)

    const adapter = createXmtpSenderAdapter(manager as never)

    await expect(adapter.canMessage(["0xabc"])).rejects.toBe(boom)
  })

  it("re-throws sendRequest errors so the broadcaster can map them to failed", async () => {
    const manager = makeFakeManager()
    const boom = new Error("peer has no inbox")
    manager.sendRequest.mockRejectedValue(boom)

    const adapter = createXmtpSenderAdapter(manager as never)

    await expect(adapter.sendRequest("0xabc", {} as never)).rejects.toBe(boom)
  })
})
