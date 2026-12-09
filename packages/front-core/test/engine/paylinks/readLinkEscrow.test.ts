import { afterEach, describe, expect, it, vi } from "vitest"
import { WalletError } from "@obsidion/core/errors"
import { readLinkEscrow } from "../../../src/engine/paylinks/readLinkEscrow"

const failing = (error: Error) => ({ read: () => Promise.reject(error) })

describe("readLinkEscrow", () => {
  afterEach(() => vi.restoreAllMocks())

  it("refuses a note the link was not made for with its code, and logs nothing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const refusal = new WalletError("paylink.termsMismatch")
    await expect(readLinkEscrow(failing(refusal))).rejects.toBe(refusal)
    expect(warn).not.toHaveBeenCalled()
  })

  it("reads any other failure as no read, and logs it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const failure = new Error("node down")
    expect(await readLinkEscrow(failing(failure))).toBeUndefined()
    expect(warn).toHaveBeenCalledWith("[paylink.noteUnread]", failure)
  })
})
