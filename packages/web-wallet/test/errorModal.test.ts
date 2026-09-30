import { afterEach, describe, expect, it, vi } from "vitest"
import {
  type ErrorModalPayload,
  showErrorModal,
  showReportableError,
  subscribeErrorModal,
} from "../src/errors/errorModal"

const WEDGED_TAB_MESSAGE =
  "Your browser is still holding an earlier passkey request. Close any open passkey dialog, " +
  "reload this page, and try again."

function shown(error: unknown): ErrorModalPayload {
  const seen: ErrorModalPayload[] = []
  const unsub = subscribeErrorModal((p) => seen.push(p))
  showReportableError(error, "paylink:create")
  unsub()
  expect(seen).toHaveLength(1)
  return seen[0]!
}

describe("showReportableError", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("shows a wedged passkey request as a known error with a reload, not a report", async () => {
    const reload = vi.fn()
    vi.stubGlobal("location", { reload })
    const payload = shown(new Error(WEDGED_TAB_MESSAGE))

    expect(payload).toMatchObject({ message: WEDGED_TAB_MESSAGE, context: "paylink:create" })
    expect(payload.title).toBe("Passkey request still open")
    expect(payload.showReport).toBeFalsy()
    expect(payload.retry?.label).toBe("Reload page")
    payload.retry!.run()
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce())
  })

  it("tells the person to wait and reload for a WebAssembly memory failure, and keeps the report", async () => {
    const reload = vi.fn()
    vi.stubGlobal("location", { reload })
    const error = Object.assign(new Error("Out of memory"), { name: "RangeError" })
    const seen: ErrorModalPayload[] = []
    const unsub = subscribeErrorModal((p) => seen.push(p))
    showReportableError(error, "request-link:create", {
      message: "The request link wasn't created — try again.",
    })
    unsub()

    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({
      title: "Not enough memory",
      message:
        "The browser could not give zk.money the memory it needs. Wait a few seconds, then reload the page.",
      detail: error.stack,
      showReport: true,
      context: "request-link:create",
    })
    expect(seen[0]!.retry?.label).toBe("Reload page")
    seen[0]!.retry!.run()
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce())
  })

  it("offers a report for an unknown error", () => {
    expect(shown(new Error("boom"))).toMatchObject({ title: "Unexpected error", showReport: true })
  })
})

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
