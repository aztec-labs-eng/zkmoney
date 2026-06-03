import { describe, it, expect, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  createArchive: vi.fn().mockResolvedValue(undefined),
}))

vi.mock("expo", () => ({
  requireNativeModule: (name: string) => {
    if (name !== "XMTP") throw new Error(`unexpected native module: ${name}`)
    return {
      createArchive: mocks.createArchive,
    }
  },
}))

import { createXmtpArchiveNative } from "../../../src/backend/xmtp/xmtpNativeArchive"

describe("createXmtpArchiveNative", () => {
  it("calls the XMTP native createArchive bridge with the iOS 6-argument signature", async () => {
    await createXmtpArchiveNative("inst-1", "/tmp/xmtp.bin", new Uint8Array([1, 2, 3]))

    expect(mocks.createArchive).toHaveBeenCalledOnce()
    const call = mocks.createArchive.mock.calls[0]
    expect(call).toEqual([
      "inst-1",
      "/tmp/xmtp.bin",
      [1, 2, 3],
      undefined,
      undefined,
      ["messages", "consent"],
    ])
    expect(call).toHaveLength(6)
  })
})
