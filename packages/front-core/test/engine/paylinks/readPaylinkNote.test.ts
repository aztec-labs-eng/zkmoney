import { afterEach, describe, expect, it, vi } from "vitest"
import { WalletError } from "@obsidion/core/errors"
import { PAYLINK_TERMS_REFUSAL, type PaylinkService } from "@obsidion/sdk"
import { readPaylinkNote } from "../../../src/engine/paylinks/readPaylinkNote"

const service = (error: Error) =>
  ({
    sync_note: async () => {
      throw error
    },
  } as unknown as PaylinkService)

describe("readPaylinkNote", () => {
  afterEach(() => vi.restoreAllMocks())

  it("refuses a note the link was not made for with its code, and logs nothing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const read = readPaylinkNote(service(new Error(PAYLINK_TERMS_REFUSAL)), {} as never)
    await expect(read).rejects.toBeInstanceOf(WalletError)
    await expect(read).rejects.toMatchObject({
      code: "paylink.termsMismatch",
      message: PAYLINK_TERMS_REFUSAL,
    })
    expect(warn).not.toHaveBeenCalled()
  })

  it("reads any other failure as no note, and logs it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const failure = new Error("node down")
    expect(await readPaylinkNote(service(failure), {} as never)).toBeUndefined()
    expect(warn).toHaveBeenCalledWith("[paylink.noteUnread]", failure)
  })
})
