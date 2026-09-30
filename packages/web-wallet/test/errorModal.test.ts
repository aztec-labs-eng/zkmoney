import { describe, expect, it, vi } from "vitest"
import {
  type ErrorModalPayload,
  showErrorModal,
  showReportableError,
  subscribeErrorModal,
} from "../src/errors/errorModal"
import { reloadPage } from "../src/platform/storage/walletStorage"

vi.mock("../src/platform/storage/walletStorage", () => ({ reloadPage: vi.fn() }))

describe("errorModal emitter", () => {
  it("buffers pre-mount errors (capped at 3) and flushes on subscribe", () => {
    for (let i = 0; i < 5; i++) showErrorModal({ title: `t${i}`, message: "m" })
    const seen: string[] = []
    const unsub = subscribeErrorModal((p) => seen.push(p.title))
    expect(seen).toEqual(["t0", "t1", "t2"])

    showErrorModal({ title: "live", message: "m" })
    expect(seen).toEqual(["t0", "t1", "t2", "live"])

    unsub()
    showErrorModal({ title: "after", message: "m" })
    expect(seen).toHaveLength(4)
  })
})

describe("showReportableError for a WebAssembly memory failure", () => {
  function reported(raw: unknown, message?: string): ErrorModalPayload {
    let payload: ErrorModalPayload | undefined
    const unsub = subscribeErrorModal((p) => (payload = p))
    showReportableError(raw, "deposit:resolve", { message })
    unsub()
    return payload!
  }

  it("tells the person to reload, offers a reload and keeps the report", async () => {
    const error = Object.assign(new Error("Out of memory"), { name: "RangeError" })
    const payload = reported(error, "The request link wasn't created — try again.")
    expect(payload).toMatchObject({
      title: "Not enough memory",
      message:
        "The browser could not give zk.money the memory it needs. Wait a few seconds, then reload the page.",
      detail: error.stack,
      showReport: true,
      context: "deposit:resolve",
    })
    expect(payload.retry?.label).toBe("Reload page")

    payload.retry!.run()
    await vi.waitFor(() => expect(reloadPage).toHaveBeenCalledOnce())
  })

  it("keeps the unexpected-error modal for another failure", () => {
    const payload = reported(new Error("boom"))
    expect(payload).toMatchObject({ title: "Unexpected error", message: "boom", showReport: true })
    expect(payload.retry).toBeUndefined()
  })
})
