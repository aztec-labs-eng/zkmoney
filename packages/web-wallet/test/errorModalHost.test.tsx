import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ErrorModalHost } from "../src/errors/ErrorModalHost"
import { showErrorModal } from "../src/errors/errorModal"
import { useAsyncAction } from "../src/ui/hooks"

vi.mock("../src/config/env", () => ({ getConfig: () => ({ network: "sandbox" }) }))
// Pin the API URL and session id; keep fireEvent/failureCode real (consent-gated off in tests).
vi.mock("../src/lib/analytics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/analytics")>()),
  analyticsUrl: "http://api.test",
  reportId: () => "test-report-id",
  appVersion: "test",
}))
// The DS button drags in liquid-glass optics that jsdom can't render; the test is about behavior.
vi.mock("@obsidion/web-ds", () => ({
  PrimaryGradientButton: ({
    title,
    onClick,
    isDisabled,
  }: {
    title: string
    onClick?: () => void
    isDisabled?: boolean
  }) => (
    <button disabled={isDisabled} onClick={onClick}>
      {title}
    </button>
  ),
  TopNavIconButton: ({ ariaLabel, onClick }: { ariaLabel: string; onClick?: () => void }) => (
    <button aria-label={ariaLabel} onClick={onClick}>
      {ariaLabel}
    </button>
  ),
}))

describe("ErrorModalHost", () => {
  let container: HTMLDivElement
  let root: Root
  const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined)
  const fetchMock = vi.fn(async () => ({ ok: true } as Response))

  beforeEach(() => {
    // jsdom has no navigator.clipboard.
    Object.assign(navigator, { clipboard: { writeText } })
    vi.stubGlobal("fetch", fetchMock)
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => root.render(<ErrorModalHost />))
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    writeText.mockClear()
    fetchMock.mockClear()
    vi.unstubAllGlobals()
  })

  const button = (label: string) =>
    [...container.querySelectorAll("button")].find((b) => b.textContent === label)

  it("shows a thrown error's stack; Copy writes the report, Report POSTs it to the API", async () => {
    // A flow throws; the catch block surfaces it with the stack as detail.
    try {
      throw new Error("Balance too low")
    } catch (e) {
      const err = e as Error
      act(() =>
        showErrorModal({
          title: "Transaction error",
          message: err.message,
          detail: err.stack,
          showReport: true,
          context: "test:throw",
        }),
      )
    }

    expect(container.textContent).toContain("Transaction error")
    expect(container.textContent).toContain("Balance too low")
    expect(container.textContent).toContain("errorModalHost.test") // a stack frame is visible
    expect(button("Copy")).toBeDefined()
    expect(button("Report")).toBeDefined()

    // Report POSTs the full payload to /error-reports — no clipboard involved, no consent gate.
    await act(async () => button("Report")!.click())
    expect(writeText).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledOnce()
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe("http://api.test/error-reports")
    const body = JSON.parse(init.body as string)
    expect(body.title).toBe("Transaction error")
    expect(body.message).toBe("Balance too low")
    expect(body.detail).toContain("errorModalHost.test") // the stack made it to the API
    expect(body.context).toBe("test:throw")
    expect(body.session_id).toBe("test-report-id")
    expect(body.platform).toBe("web")
    expect(button("Sent")).toBeDefined()

    await act(async () => button("Copy")!.click())

    const copied = writeText.mock.calls[0][0]
    expect(copied).toContain("Message: Balance too low")
    expect(copied).toContain("Detail: Error: Balance too low")
    expect(copied).toContain("errorModalHost.test") // the stack made it into the report
    expect(copied).toContain("Context: test:throw")
    expect(button("Copied")).toBeDefined()

    // Corner close dismisses.
    act(() => button("Close")!.click())
    expect(container.textContent).toBe("")
  })

  it("auto-surfaces an uncaught flow rejection — no showErrorModal call at the site", async () => {
    // A flow with no try/catch and no .catch — e.g. paylink creation kicked off fire-and-forget.
    const createPaylink = async () => {
      throw new Error("Paylink creation failed: sponsor unreachable")
    }

    // jsdom never fires unhandledrejection itself (and vitest would fail the test on a truly
    // unhandled promise), so capture the reason and dispatch the browser event by hand.
    const reason = await createPaylink().catch((e: unknown) => e)
    const event = new Event("unhandledrejection") as Event & { reason: unknown }
    event.reason = reason
    act(() => {
      window.dispatchEvent(event)
    })

    // The modal appeared on its own, with the stack and Copy / Report.
    expect(container.textContent).toContain("Unexpected error")
    expect(container.textContent).toContain("Paylink creation failed: sponsor unreachable")
    expect(container.textContent).toContain("errorModalHost.test")

    await act(async () => button("Copy")!.click())
    const copied = writeText.mock.calls[0][0]
    expect(copied).toContain("Detail: Error: Paylink creation failed: sponsor unreachable")
    expect(copied).toContain("Context: unhandled")

    act(() => button("Close")!.click())
    expect(container.textContent).toBe("")
  })

  it("auto-surfaces an uncaught synchronous throw", () => {
    const err = new Error("boom in a handler")
    const event = new Event("error") as Event & { error: unknown }
    event.error = err
    act(() => {
      window.dispatchEvent(event)
    })
    expect(container.textContent).toContain("boom in a handler")
  })

  it("ignores an uncaught error thrown by a browser extension script", () => {
    const err = new Error("The source https://wallet.zk.money/ has not been authorized yet")
    err.stack = `Error: ${err.message}\n    at m (chrome-extension://onhogfjeacnfoofkfgppdlbmlmnplgbn/page.js:2:155931)`
    const event = new Event("error") as Event & { error: unknown; filename: string }
    event.error = err
    event.filename = "chrome-extension://onhogfjeacnfoofkfgppdlbmlmnplgbn/page.js"
    act(() => {
      window.dispatchEvent(event)
    })
    expect(container.textContent).toBe("")
  })

  it("ignores an uncaught rejection whose stack comes from a browser extension script", () => {
    const reason = new Error("The source https://wallet.zk.money/ has not been authorized yet")
    reason.stack = `Error: ${reason.message}\n    at m (chrome-extension://onhogfjeacnfoofkfgppdlbmlmnplgbn/page.js:2:155931)`
    const event = new Event("unhandledrejection") as Event & { reason: unknown }
    event.reason = reason
    act(() => {
      window.dispatchEvent(event)
    })
    expect(container.textContent).toBe("")
  })

  it("surfaces an error caught by a screen action instead of swallowing it into toast state", async () => {
    function CaughtAction() {
      const { run } = useAsyncAction()
      return (
        <button
          onClick={() =>
            void run(async () => {
              throw new Error("caught action failed")
            }, "caught_action")
          }
        >
          Run caught action
        </button>
      )
    }

    act(() =>
      root.render(
        <>
          <ErrorModalHost />
          <CaughtAction />
        </>,
      ),
    )
    await act(async () => {
      button("Run caught action")!.click()
    })

    expect(container.textContent).toContain("Unexpected error")
    expect(container.textContent).toContain("caught action failed")
    expect(container.textContent).toContain("errorModalHost.test")
    expect(button("Copy")).toBeDefined()
    expect(button("Report")).toBeDefined()
    expect(button("Close")).toBeDefined()
  })
})
