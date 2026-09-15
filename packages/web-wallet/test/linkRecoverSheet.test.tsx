/**
 * The creator-recovery confirm sheet: it names the recovery, says what to expect of the race, runs
 * the matching submit leg, and maps a lost race to the shared already-spent copy instead of a
 * reportable stack. While the refund runs it offers Stop, and a refund that may have been sent
 * says so instead of offering a retry.
 */
import React, { act } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createRoot, type Root } from "react-dom/client"
import { PAYLINK_ALREADY_SPENT_MESSAGE } from "@obsidion/front-core"
import {
  cancelOperation,
  makeAbortError,
  markSending,
  operationStatus,
  startOperation,
} from "@obsidion/sdk"

const h = vi.hoisted(() => ({
  recoverSponsoredLink: vi.fn(),
  requestOperationCancel: vi.fn(),
  showErrorModal: vi.fn(),
  showReportableError: vi.fn(),
  fireEvent: vi.fn(),
}))

vi.mock("../src/features/paylink/sponsoredPaylink", () => ({
  recoverSponsoredLink: h.recoverSponsoredLink,
}))
vi.mock("../src/features/operationCancel", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/features/operationCancel")>()),
  requestOperationCancel: h.requestOperationCancel,
}))
vi.mock("../src/errors/errorModal", () => ({
  showErrorModal: h.showErrorModal,
  showReportableError: h.showReportableError,
}))
vi.mock("../src/lib/analytics", () => ({ fireEvent: h.fireEvent, failureCode: () => "unknown" }))
// The DS drags in liquid-glass optics jsdom can't render; this test is about the sheet's content.
vi.mock("@obsidion/web-ds", () => ({
  ConfirmationSheetDetailRow: ({ label, value }: { label: string; value: React.ReactNode }) => (
    <div>
      {label}
      <span>{value}</span>
    </div>
  ),
  DoubleCheckIcon: () => null,
  PrimaryGradientButton: ({
    title,
    isDisabled,
    onClick,
  }: {
    title: string
    isDisabled?: boolean
    onClick?: () => void
  }) => (
    <button disabled={isDisabled} onClick={onClick}>
      {title}
    </button>
  ),
  Spinner: () => null,
  TopNavIconButton: () => null,
}))

const { LinkRecoverModal } = await import("../src/features/paylink/LinkRecoverModal")
const { SubmittedTxError, runUserFlow } = await import("../src/features/provingGate")

/** Runs `body` as the refund flow does: it owns the modal's id until it settles. */
function asFlow(body: (operationId: string) => Promise<unknown>) {
  h.recoverSponsoredLink.mockImplementation(
    (_deps: unknown, _fragment: string, _onStage: unknown, operationId: string) =>
      runUserFlow(() => body(operationId), { operationId }),
  )
}

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const DEPS = {} as never
const CREATED_MS = Date.UTC(2026, 4, 1, 12, 0)

describe("LinkRecoverModal", () => {
  let container: HTMLDivElement
  let root: Root

  const button = (title: string) =>
    Array.from(container.querySelectorAll("button")).find((b) => b.textContent === title)

  const render = (action: "reclaim" | "cancel", deps: unknown = DEPS) =>
    // `deps` is passed through as-is; pass null (not undefined) for the still-loading case, or the
    // default parameter takes over.
    act(async () => {
      root.render(
        <LinkRecoverModal
          action={action}
          deps={deps as never}
          fragment="frag"
          amount="30 DAI"
          createdMs={CREATED_MS}
          untilClaimableSec={Math.floor(CREATED_MS / 1000) + 86_400}
          onClose={vi.fn()}
        />,
      )
    })

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    h.recoverSponsoredLink.mockResolvedValue(undefined)
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.clearAllMocks()
  })

  it("tells a reclaimer the window closed and what a last-moment claim means", async () => {
    await render("reclaim")
    expect(container.textContent).toContain("claim window on this link has closed")
    expect(container.textContent).toContain("come back to your balance")
    expect(container.textContent).toContain("fails harmlessly")
    expect(container.textContent).toContain("30 DAI")
    expect(button("Reclaim funds")).toBeTruthy()
  })

  it("tells a canceller nobody has claimed the link yet", async () => {
    await render("cancel")
    expect(container.textContent).toContain("Nobody has claimed this link yet")
    expect(container.textContent).toContain("come back to your balance")
    expect(button("Cancel link")).toBeTruthy()
  })

  it("runs the refund leg for a reclaim and reports the funds are back", async () => {
    await render("reclaim")
    await act(async () => button("Reclaim funds")!.click())
    expect(h.recoverSponsoredLink).toHaveBeenCalledWith(
      DEPS,
      "frag",
      expect.any(Function),
      expect.stringMatching(/^paylink-refund_/),
    )
    expect(container.textContent).toContain("30 DAI is back in your balance.")
  })

  it("Stop asks to cancel the modal's own refund, and a stopped refund returns to the form quietly", async () => {
    asFlow(async (operationId) => {
      const op = startOperation("paylink-refund", operationId)
      try {
        await new Promise((_, reject) =>
          op.context.abortController.signal.addEventListener("abort", () =>
            reject(makeAbortError()),
          ),
        )
      } finally {
        op.end()
      }
    })
    await render("reclaim")
    await act(async () => button("Reclaim funds")!.click())
    await act(async () => button("Stop")!.click())

    const operationId = h.recoverSponsoredLink.mock.calls[0][3]
    expect(h.requestOperationCancel).toHaveBeenCalledWith({ operationId, noun: "reclaim" })
    // The confirm host cancels on the user's say-so.
    await act(async () => void cancelOperation(operationId))
    expect(button("Reclaim funds")).toBeTruthy()
    expect(h.showErrorModal).not.toHaveBeenCalled()
    expect(h.showReportableError).not.toHaveBeenCalled()
    expect(h.fireEvent).not.toHaveBeenCalledWith("action_failed", expect.anything())
  })

  it("reads Stopping as soon as a Stop is confirmed before the refund opens", async () => {
    let finishPrework!: () => void
    asFlow(async (operationId) => {
      await new Promise<void>((resolve) => {
        finishPrework = resolve
      })
      // The runner refuses an operation cancelled before it opens.
      if (operationStatus(operationId).cancelled) throw new Error("refused")
    })
    await render("cancel")
    await act(async () => button("Cancel link")!.click())
    expect(button("Stop")?.disabled).toBe(false)

    await act(async () => void cancelOperation(h.recoverSponsoredLink.mock.calls[0][3]))
    expect(button("Stopping…")?.disabled).toBe(true)
    await act(async () => finishPrework())
    expect(button("Cancel link")).toBeTruthy()
    expect(h.showReportableError).not.toHaveBeenCalled()
  })

  it("offers no Stop once the refund is being sent", async () => {
    let release!: () => void
    asFlow(async (operationId) => {
      const op = startOperation("paylink-refund", operationId)
      markSending(op.context)
      try {
        await new Promise<void>((resolve) => {
          release = resolve
        })
      } finally {
        op.end()
      }
    })
    await render("reclaim")
    await act(async () => button("Reclaim funds")!.click())
    expect(container.textContent).toContain("Preparing…")
    expect(button("Stop")).toBeUndefined()
    await act(async () => release())
  })

  it("a Stop confirmed after the refund already failed changes nothing, and the error stands", async () => {
    let fail!: (e: Error) => void
    asFlow(
      () =>
        new Promise((_, reject) => {
          fail = reject
        }),
    )
    await render("reclaim")
    await act(async () => button("Reclaim funds")!.click())
    await act(async () => button("Stop")!.click())
    await act(async () => fail(new Error("network unreachable")))

    expect(h.showReportableError).toHaveBeenCalledOnce()
    expect(button("Reclaim funds")).toBeTruthy()
    const [{ operationId }] = h.requestOperationCancel.mock.calls[0]
    expect(cancelOperation(operationId)).toBe("none")
  })

  it("a refund that may have been sent says so with Done, and offers no retry", async () => {
    h.recoverSponsoredLink.mockRejectedValue(
      new SubmittedTxError(`0x${"0a".repeat(32)}`, new Error("timeout")),
    )
    await render("cancel")
    await act(async () => button("Cancel link")!.click())
    expect(container.textContent).toContain("Not confirmed")
    expect(container.textContent).toContain("We couldn't confirm the refund.")
    expect(button("Done")).toBeTruthy()
    expect(button("Cancel link")).toBeUndefined()
    expect(h.showReportableError).not.toHaveBeenCalled()
    expect(h.showErrorModal).not.toHaveBeenCalled()
  })

  it("runs the cancel leg for a cancel", async () => {
    await render("cancel")
    await act(async () => button("Cancel link")!.click())
    expect(h.recoverSponsoredLink).toHaveBeenCalledOnce()
    expect(container.textContent).toContain("30 DAI is back in your balance.")
  })

  it("maps a lost race to the shared already-spent copy, not a stack", async () => {
    h.recoverSponsoredLink.mockRejectedValue(new Error("Existing nullifier 0x1234"))
    await render("cancel")
    await act(async () => button("Cancel link")!.click())
    expect(h.showErrorModal).toHaveBeenCalledWith(
      expect.objectContaining({ message: PAYLINK_ALREADY_SPENT_MESSAGE }),
    )
    expect(h.showReportableError).not.toHaveBeenCalled()
    // Back on the form, so the user can re-check the link's status.
    expect(button("Cancel link")).toBeTruthy()
  })

  it("keeps every other failure reportable", async () => {
    h.recoverSponsoredLink.mockRejectedValue(new Error("network unreachable"))
    await render("reclaim")
    await act(async () => button("Reclaim funds")!.click())
    expect(h.showReportableError).toHaveBeenCalledOnce()
    expect(h.showErrorModal).not.toHaveBeenCalled()
    expect(h.fireEvent).toHaveBeenCalledWith(
      "action_failed",
      expect.objectContaining({ action: "paylink:reclaim" }),
    )
  })

  it("refuses to submit before the wallet finishes loading", async () => {
    await render("cancel", null)
    await act(async () => button("Cancel link")!.click())
    expect(h.recoverSponsoredLink).not.toHaveBeenCalled()
    expect(h.showReportableError).toHaveBeenCalledOnce()
  })
})
