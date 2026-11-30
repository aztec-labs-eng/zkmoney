import { afterEach, describe, expect, it, vi } from "vitest"
import { WalletError, type ErrorCode } from "@obsidion/core/errors"
import { errorCatalog, type ErrorEntry } from "@obsidion/wallet-features/errorCatalog"
import { reload } from "@obsidion/wallet-features/errorCatalog.copy"
import { LIMITS_DOCS_URL } from "../../src/lib/links"
import { createErrorModal, errorPayload } from "../../src/errors/errorModal"
import { testAnalytics } from "../support/analytics"

const WEDGED_TAB_MESSAGE =
  "Your browser is still holding an earlier passkey request. Close any open passkey dialog, " +
  "reload this page, and try again."

const oom = () => Object.assign(new Error("Out of memory"), { name: "RangeError" })
const step = { label: "Try the step", run: () => {} }
const stepTitle = "Step stopped"

describe("errorPayload over the catalog", () => {
  const codes = Object.keys(errorCatalog) as ErrorCode[]

  it.each(codes)("offers %s's report and button as its entry says", (code) => {
    const entry: ErrorEntry = errorCatalog[code]
    const payload = errorPayload(new WalletError(code), "test:step", { retry: step })
    expect(!!payload.showReport).toBe(entry.severity === "failure")
    if (entry.retry === "step") expect(payload.retry).toBe(step)
    if (entry.retry === "reload") expect(payload.retry?.label).toBe(reload)
    if (entry.retry === "none") expect(payload.retry).toBeUndefined()
  })

  it.each(codes.filter((code) => (errorCatalog[code] as ErrorEntry).title))(
    "shows %s under its own title over the call site's",
    (code) => {
      const payload = errorPayload(new WalletError(code), "test:step", { title: stepTitle })
      expect(payload.title).toBe((errorCatalog[code] as ErrorEntry).title)
    },
  )

  it("takes the call site's title for a code without one", () => {
    const payload = errorPayload(new WalletError("tx.failed"), "test:step", { title: stepTitle })
    expect(payload.title).toBe(stepTitle)
  })
})

describe("errorPayload", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("links a batch priced above the sponsor's fee cap to the docs on sponsored fees", () => {
    const overCap = new Error("Assertion failed: Gas settings exceed whitelist max_fee")
    const payload = errorPayload(overCap, "paylink:create")
    expect(payload.link?.href).toBe(LIMITS_DOCS_URL)
    expect(payload.title).toBe(errorCatalog["sponsorship.feesTooHigh"].title)
  })

  it("keeps the frames of each cause a failure wraps in its detail", () => {
    const closed = new Error("socket closed")
    const down = new Error("network down", { cause: closed })
    const failed = new WalletError("identity.logoutFailed", undefined, { cause: down })
    expect(errorPayload(failed, "identity:logout").detail).toBe(
      [failed.stack, `Caused by: ${down.stack}`, `Caused by: ${closed.stack}`].join("\n"),
    )
  })

  it("shows a wedged passkey request as a known error with a reload, not a report", async () => {
    const reloadPage = vi.fn()
    vi.stubGlobal("location", { reload: reloadPage })
    const payload = errorPayload(new Error(WEDGED_TAB_MESSAGE), "paylink:create")

    expect(payload).toMatchObject({ message: WEDGED_TAB_MESSAGE, context: "paylink:create" })
    expect(payload.title).toBe("Passkey request still open")
    expect(payload.showReport).toBeFalsy()
    expect(payload.retry?.label).toBe(reload)
    payload.retry!.run()
    await vi.waitFor(() => expect(reloadPage).toHaveBeenCalledOnce())
  })

  it("reads parallel tasks that all ran out of memory as out of memory, and keeps the report", async () => {
    const reloadPage = vi.fn()
    vi.stubGlobal("location", { reload: reloadPage })
    const error = new AggregateError([
      new AggregateError([oom(), oom(), oom()]),
      new AggregateError([oom(), oom(), oom(), oom()]),
    ])
    const payload = errorPayload(error, "request-link:create", { message: "The step's own words" })
    const entry = errorCatalog["browser.outOfMemory"]

    expect(payload).toMatchObject({
      title: entry.title,
      message: entry.words,
      detail: error.stack,
      showReport: true,
      context: "request-link:create",
    })
    payload.retry!.run()
    await vi.waitFor(() => expect(reloadPage).toHaveBeenCalledOnce())
  })
})

describe("errorPayload with a value that is not an Error", () => {
  const reported = (raw: unknown) => errorPayload(raw, "unhandled")

  it.each([
    [{ message: " ", shortMessage: "Request timed out" }, "Request timed out"],
    [{ code: "ACTION_REJECTED", message: "Rejected" }, "Rejected (code ACTION_REJECTED)"],
    [{ code: -32000 }, "Error code -32000"],
    [[4001, "0xsecret"], "Non-Error object with no named keys"],
  ])("reads %j as %s", (raw, message) => {
    expect(reported(raw).message).toBe(message)
  })

  it("still reports an object whose message getter throws", () => {
    const raw = Object.defineProperty({}, "message", {
      get: () => {
        throw new Error("getter")
      },
    })
    expect(reported(raw).message).toBe("Non-Error object that cannot be read")
  })

  it("names only the keys of an object with no message or code", () => {
    const address = `0x${"ab".repeat(20)}`
    const { message, detail } = reported({ data: "0xsecret", reason: 7, [address]: 1 })
    expect(message).toBe("Non-Error object with keys: data, reason")
    expect(`${message}\n${detail}`).not.toMatch(/0xsecret|0xabab|\[object Object\]/)
  })

  it("names at most ten keys", () => {
    const raw = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`k${i}`, i]))
    expect(reported(raw).message).toBe(
      "Non-Error object with keys: k0, k1, k2, k3, k4, k5, k6, k7, k8, k9",
    )
  })
})

describe("createErrorModal", () => {
  afterEach(() => vi.restoreAllMocks())

  it("keeps a failure raised before any host shows it, with the device it was raised on", () => {
    const { tracker } = testAnalytics().passkeys
    const errors = createErrorModal(tracker)
    errors.report(new WalletError("tx.failed"), "test:step")
    expect(errors.shown.get()).toEqual([
      expect.objectContaining({ context: "test:step", env: expect.anything() }),
    ])
  })

  it("shows the error without a device description when the device cannot be described", () => {
    const { tracker } = testAnalytics().passkeys
    vi.spyOn(tracker, "snapshot").mockImplementation(() => {
      throw new Error("no device")
    })
    const errors = createErrorModal(tracker)
    errors.report(new WalletError("tx.failed"), "test:step")
    expect(errors.shown.get()).toEqual([expect.objectContaining({ env: undefined })])
  })
})
