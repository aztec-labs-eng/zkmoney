/**
 * Cancelling by operation id: the confirm host asks before it cancels, says when it is too late, and
 * the status hook follows the operation from claim to retirement.
 */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  cancelOperation,
  claimOperation,
  markSending,
  nextOperationId,
  operationStatus,
  retireOperation,
  startOperation,
  type OperationHandle,
} from "@obsidion/sdk"

vi.mock("@obsidion/web-ds", () => ({
  GradientText: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  PrimaryGradientButton: ({ title, onClick }: { title: string; onClick: () => void }) => (
    <button onClick={onClick}>{title}</button>
  ),
  TopNavIconButton: ({ onClick, ariaLabel }: { onClick: () => void; ariaLabel: string }) => (
    <button aria-label={ariaLabel} onClick={onClick} />
  ),
}))

const { OperationCancelHost, requestOperationCancel, useOperationStatus, useSheetCancel } =
  await import("../src/features/operationCancel")

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

function buttonNamed(container: HTMLElement, name: string): HTMLButtonElement | undefined {
  return [...container.querySelectorAll("button")].find(
    (b) => b.textContent === name || b.getAttribute("aria-label") === name,
  )
}

describe("OperationCancelHost", () => {
  let container: HTMLDivElement
  let root: Root
  let live: OperationHandle | undefined

  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => root.render(<OperationCancelHost />))
  })

  afterEach(async () => {
    live?.end()
    live = undefined
    await act(async () => root.unmount())
    container.remove()
  })

  it("asks with the noun's copy, then cancels the named operation and closes", async () => {
    live = startOperation("send", nextOperationId("send"))
    await act(async () => requestOperationCancel({ operationId: live!.operationId, noun: "send" }))

    expect(container.textContent).toContain("Cancel this send?")
    expect(container.textContent).toContain("Nothing is sent.")
    expect(live.context.abortController.signal.aborted).toBe(false)

    await act(async () => buttonNamed(container, "Cancel send")!.click())

    expect(live.context.abortController.signal.aborted).toBe(true)
    expect(container.textContent).toBe("")
  })

  it("says it is too late, with nothing to confirm, once the tx is being sent", async () => {
    live = startOperation("withdraw", nextOperationId("withdraw"))
    markSending(live.context)
    await act(async () =>
      requestOperationCancel({ operationId: live!.operationId, noun: "withdrawal" }),
    )

    expect(buttonNamed(container, "Cancel withdrawal")).toBeUndefined()
    expect(container.textContent).toContain("Already being sent")
    expect(live.context.abortController.signal.aborted).toBe(false)
    await act(async () => buttonNamed(container, "OK")!.click())
    expect(container.textContent).toBe("")
  })

  it("runs the accepted callback only once the cancel is taken", async () => {
    const onAccepted = vi.fn()
    live = startOperation("paylink-create", nextOperationId("paylink-create"))
    await act(async () =>
      requestOperationCancel({ operationId: live!.operationId, noun: "paylink", onAccepted }),
    )
    // Still only a question at this point.
    expect(onAccepted).not.toHaveBeenCalled()

    await act(async () => buttonNamed(container, "Cancel paylink")!.click())
    expect(onAccepted).toHaveBeenCalledTimes(1)
  })

  it("does not run it when the cancel arrives too late", async () => {
    const onAccepted = vi.fn()
    live = startOperation("paylink-create", nextOperationId("paylink-create"))
    await act(async () =>
      requestOperationCancel({ operationId: live!.operationId, noun: "paylink", onAccepted }),
    )
    await act(async () => markSending(live!.context))
    await act(async () => buttonNamed(container, "OK")!.click())

    expect(onAccepted).not.toHaveBeenCalled()
  })

  it("tells a link it can still be cancelled later, where a send is simply too late", async () => {
    live = startOperation("paylink-create", nextOperationId("paylink-create"))
    await act(async () => {
      markSending(live!.context)
      requestOperationCancel({ operationId: live!.operationId, noun: "paylink" })
    })

    // "It can't be cancelled now" would read as "this link is beyond help" moments before the
    // escrow refund becomes available on the same button.
    expect(container.textContent).toContain("Already being sent")
    expect(container.textContent).toContain("if nobody has claimed it")
    expect(container.textContent).not.toContain("It can't be cancelled now.")
  })

  it("switches an open confirm to too late once the tx starts sending, and keeps it after the tx ends", async () => {
    live = startOperation("send", nextOperationId("send"))
    await act(async () => requestOperationCancel({ operationId: live!.operationId, noun: "send" }))
    expect(buttonNamed(container, "Cancel send")).toBeDefined()

    await act(async () => markSending(live!.context))
    expect(container.textContent).toContain("Already being sent")
    expect(buttonNamed(container, "Cancel send")).toBeUndefined()

    await act(async () => live!.end())
    live = undefined
    expect(container.textContent).toContain("Already being sent")
    await act(async () => buttonNamed(container, "OK")!.click())
    expect(container.textContent).toBe("")
  })

  it("closes quietly when there is nothing left to cancel", async () => {
    await act(async () =>
      requestOperationCancel({ operationId: nextOperationId("send"), noun: "paylink" }),
    )
    expect(container.textContent).toContain("the link won't work")

    await act(async () => buttonNamed(container, "Cancel paylink")!.click())

    expect(container.textContent).toBe("")
  })

  it("closing without confirming cancels nothing", async () => {
    live = startOperation("paylink-claim", nextOperationId("paylink-claim"))
    await act(async () => requestOperationCancel({ operationId: live!.operationId, noun: "claim" }))

    await act(async () => buttonNamed(container, "Close")!.click())

    expect(container.textContent).toBe("")
    expect(live.context.abortController.signal.aborted).toBe(false)
  })

  it("moves focus to the fallback when the confirm closes and its opener is gone", async () => {
    vi.useFakeTimers()
    try {
      const fallback = document.createElement("button")
      document.body.appendChild(fallback)
      live = startOperation("send", nextOperationId("send"))
      await act(async () =>
        requestOperationCancel({
          operationId: live!.operationId,
          noun: "reclaim",
          returnFocus: () => fallback,
        }),
      )
      expect(container.textContent).toContain("Stop this?")

      await act(async () => buttonNamed(container, "Stop")!.click())
      ;(document.activeElement as HTMLElement | null)?.blur()
      await act(async () => vi.runAllTimers())

      expect(document.activeElement).toBe(fallback)
      fallback.remove()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe("useOperationStatus", () => {
  let container: HTMLDivElement
  let root: Root

  function Probe({ operationId }: { operationId: string }) {
    const status = useOperationStatus(operationId)
    return <span>{`${status.phase}:${status.cancelled}`}</span>
  }

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("follows an operation that is cancelled before it opens", async () => {
    const operationId = nextOperationId("send")
    await act(async () => root.render(<Probe operationId={operationId} />))
    expect(container.textContent).toBe("unknown:false")

    await act(async () => claimOperation(operationId))
    expect(container.textContent).toBe("pending:false")

    await act(async () => void cancelOperation(operationId))
    expect(container.textContent).toBe("pending:true")

    await act(async () => retireOperation(operationId))
    expect(container.textContent).toBe("unknown:false")
  })

  it("follows an operation that runs, is cancelled by another caller, and ends", async () => {
    const operationId = nextOperationId("send")
    await act(async () => root.render(<Probe operationId={operationId} />))
    let handle: OperationHandle | undefined
    await act(async () => {
      claimOperation(operationId)
      handle = startOperation("send", operationId)
    })
    expect(container.textContent).toBe("running:false")

    await act(async () => void cancelOperation(operationId))
    expect(container.textContent).toBe("running:true")

    await act(async () => handle!.end())
    expect(container.textContent).toBe("ended:true")
    await act(async () => retireOperation(operationId))
  })

  it("shows sending once the tx is being sent", async () => {
    const operationId = nextOperationId("send")
    await act(async () => root.render(<Probe operationId={operationId} />))
    let handle: OperationHandle | undefined
    await act(async () => {
      handle = startOperation("send", operationId)
    })
    await act(async () => markSending(handle!.context))
    expect(container.textContent).toBe("sending:false")
    await act(async () => handle!.end())
  })
})

describe("useSheetCancel", () => {
  let container: HTMLDivElement
  let root: Root

  function Sheet({ operationId }: { operationId?: string }) {
    const { onCancel, cancelling } = useSheetCancel(operationId)
    return (
      <button disabled={!onCancel} onClick={onCancel}>
        {cancelling ? "Cancelling…" : "Cancel"}
      </button>
    )
  }
  const sheetButton = () => container.querySelector("button")!

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("offers nothing without an id, or before the flow claims it", async () => {
    await act(async () => root.render(<Sheet />))
    expect(sheetButton().disabled).toBe(true)
    await act(async () => root.render(<Sheet operationId={nextOperationId("send")} />))
    expect(sheetButton().disabled).toBe(true)
  })

  it("cancels on tap with no confirm, then reads Cancelling until the flow settles", async () => {
    const operationId = nextOperationId("paylink-create")
    await act(async () => root.render(<Sheet operationId={operationId} />))
    await act(async () => claimOperation(operationId))
    expect(sheetButton().disabled).toBe(false)

    await act(async () => sheetButton().click())
    expect(sheetButton().textContent).toBe("Cancelling…")
    expect(sheetButton().disabled).toBe(true)
    expect(operationStatus(operationId).cancelled).toBe(true)

    await act(async () => retireOperation(operationId))
    expect(sheetButton().textContent).toBe("Cancel")
  })

  it("stays offered while the operation runs and goes once the tx is being sent", async () => {
    const operationId = nextOperationId("withdraw")
    await act(async () => root.render(<Sheet operationId={operationId} />))
    let handle: OperationHandle | undefined
    await act(async () => {
      claimOperation(operationId)
      handle = startOperation("withdraw", operationId)
    })
    expect(sheetButton().disabled).toBe(false)

    await act(async () => markSending(handle!.context))
    expect(sheetButton().disabled).toBe(true)
    expect(sheetButton().textContent).toBe("Cancel")
    await act(async () => {
      handle!.end()
      retireOperation(operationId)
    })
  })
})
