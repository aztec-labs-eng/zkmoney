import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { provingProgress } from "@obsidion/proving-progress"
import { makeAbortError, markSending, operationStatus, startOperation } from "@obsidion/sdk"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const m = vi.hoisted(() => ({
  pay: vi.fn(),
  track: vi.fn(),
  fireEvent: vi.fn(),
  showErrorModal: vi.fn(),
  openPanel: vi.fn(),
  progress: {
    stage: vi.fn(),
    done: vi.fn(),
    fail: vi.fn(),
    cancel: vi.fn(),
    cancelled: vi.fn(),
    unconfirmed: vi.fn(),
  },
}))
vi.mock("@obsidion/front-core", () => ({
  ContactStorage: { get: () => ({ getEntries: async () => [] }) },
  useAccountContext: () => ({ obsidionAccount: {} }),
  useAssetContext: () => ({ tokenService: {} }),
  useAztecContext: () => ({ obsidionWallet: {} }),
  useContractServiceContext: () => ({ contractService: {} }),
  useBalance: () => ({ walletBalance: "100", assetsLoaded: false }),
}))
vi.mock("@obsidion/web-ds", () => ({ Icon: () => null, GradientSpinner: () => null }))
vi.mock("../src/lib/analytics", () => ({
  fireEvent: m.fireEvent,
  failureCode: () => "unknown",
  lapTimer: () => () => 0,
  amountBucket: () => "<50",
  requestAmountBucket: () => "<50",
}))
vi.mock("../src/errors/errorModal", () => ({
  showReportableError: vi.fn(),
  showErrorModal: m.showErrorModal,
}))
vi.mock("../src/ui/format", () => ({ parseAmount: Number, floorToCents: () => "100" }))
vi.mock("../src/ui/PayModalChrome", () => ({ PayModalChrome: () => null }))
vi.mock("../src/ui/NotificationsPanel", () => ({ openNotificationsPanel: m.openPanel }))
vi.mock("../src/platform/xmtp/MessagingBanner", () => ({ MessagingBanner: () => null }))
vi.mock("../src/features/identity/walletIdentity", () => ({
  loadWalletIdentity: () => ({ handle: "me" }),
}))
vi.mock("../src/features/contacts/contactsView", () => ({ findContactEntry: () => undefined }))
vi.mock("../src/features/contacts/contactPay", () => ({ runContactPay: m.pay }))
vi.mock("../src/features/contacts/SendScreen", () => ({ SendScreen: () => null }))
vi.mock("../src/features/contacts/ContactDetailScreen", () => ({ ContactDetailScreen: () => null }))
vi.mock("../src/features/contacts/PayAmountForm", () => ({ PayAmountForm: () => null }))
vi.mock("../src/features/contacts/PayConfirmForm", () => ({
  PayConfirmForm: ({ onConfirm }: { onConfirm: () => void }) => (
    <button onClick={onConfirm}>Send</button>
  ),
}))
vi.mock("../src/features/notifications/txProgress", () => ({
  trackSendProgress: (...args: unknown[]) => {
    m.track(...args)
    return m.progress
  },
}))

import { ContactPayScreen } from "../src/features/contacts/ContactPayScreen"
import { SubmittedTxError, runUserFlow } from "../src/features/provingGate"

type PayArgs = { operationId?: string }

let container: HTMLDivElement
let root: Root
const button = (label: string) =>
  [...container.querySelectorAll("button")].find((b) => b.textContent === label)
const click = async (label: string) => {
  const target = button(label)!
  expect(target).toBeDefined()
  await act(async () => target.click())
}

/** Runs `body` as the send flow does: it owns the screen's id until it settles. */
function asFlow(body: (operationId: string) => Promise<unknown>) {
  m.pay.mockImplementation((args: PayArgs) =>
    runUserFlow(() => body(args.operationId!), { operationId: args.operationId }),
  )
}

beforeEach(async () => {
  vi.clearAllMocks()
  m.pay.mockReset()
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () =>
    root.render(
      <MemoryRouter
        initialEntries={[
          {
            pathname: "/contacts/alice/send",
            state: { request: { id: "request", tag: "alice", amount: 25 } },
          },
        ]}
      >
        <Routes>
          <Route path="/contacts/:idOrTag/send" element={<ContactPayScreen mode="send" />} />
          <Route path="/activity" element={<div>Activity</div>} />
        </Routes>
      </MemoryRouter>,
    ),
  )
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe("send outcome tracking", () => {
  it.each([true, false])(
    "does not report cancellation on a normal send exit (signing: %s)",
    async (signing) => {
      let settle!: (result: { txHash: string }) => void
      m.pay.mockImplementation((_args, onStage) => {
        onStage("proving")
        return new Promise((resolve) => {
          settle = resolve
        })
      })
      await click("Send")
      if (signing) {
        await act(async () => provingProgress.emitSigningEnd())
        expect(container.textContent).toBe("Activity")
        expect(m.progress.done).not.toHaveBeenCalled()
      }
      await act(async () => settle({ txHash: "0xsend" }))
      expect(container.textContent).toBe("Activity")
      expect(m.fireEvent).toHaveBeenCalledWith("send_submitted", expect.anything())
      expect(m.fireEvent).not.toHaveBeenCalledWith("proving_cancelled", expect.anything())
    },
  )

  it("gives the row and the flow the same operation id", async () => {
    m.pay.mockImplementation(() => new Promise(() => {}))
    await click("Send")
    const [{ operationId }] = m.pay.mock.calls[0] as [PayArgs]
    expect(operationId).toMatch(/^send_/)
    expect(m.track).toHaveBeenCalledWith("$25 to @alice", operationId)
  })

  it("cancels by the screen's id, then returns to confirm and reports it once", async () => {
    let finishPrework!: () => void
    asFlow(async (operationId) => {
      await new Promise<void>((resolve) => {
        finishPrework = resolve
      })
      // The runner refuses an operation cancelled before it opens.
      if (operationStatus(operationId).cancelled) throw new Error("refused")
      return { txHash: "0xsend" }
    })
    await click("Send")
    await click("Cancel")
    expect(button("Cancelling…")?.disabled).toBe(true)

    await act(async () => finishPrework())
    expect(m.progress.cancel).toHaveBeenCalled()
    expect(button("Send")).toBeDefined()
    await act(async () => root.render(null))
    expect(m.fireEvent.mock.calls.filter(([name]) => name === "proving_cancelled")).toEqual([
      ["proving_cancelled", { flow: "send", stage: "resolving" }],
    ])
  })

  it("keeps Cancel through the passkey beat, and a cancel there ends as a cancel", async () => {
    asFlow(async (operationId) => {
      const op = startOperation("send", operationId)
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
    await click("Send")
    await act(async () => provingProgress.emitSigningStart())
    expect(container.textContent).toContain("Confirm with passkey")

    await click("Cancel")
    expect(m.progress.cancel).toHaveBeenCalled()
    expect(m.progress.cancelled).not.toHaveBeenCalled()
    expect(button("Send")).toBeDefined()
  })

  it("settles the row as cancelled when the abort lands after the hand-off", async () => {
    let fail!: (e: unknown) => void
    m.pay.mockImplementation(
      () =>
        new Promise((_, reject) => {
          fail = reject
        }),
    )
    await click("Send")
    await act(async () => provingProgress.emitSigningEnd())
    expect(container.textContent).toBe("Activity")

    await act(async () => fail(makeAbortError()))
    expect(m.progress.cancelled).toHaveBeenCalled()
    expect(m.progress.cancel).not.toHaveBeenCalled()
    expect(container.textContent).toBe("Activity")
  })

  it("a send that may have been sent settles unconfirmed and leaves as a success would", async () => {
    const hash = `0x${"ab".repeat(32)}`
    m.pay.mockRejectedValue(new SubmittedTxError(hash, new Error("timeout")))
    await click("Send")
    expect(m.progress.unconfirmed).toHaveBeenCalledWith(hash)
    expect(m.progress.fail).not.toHaveBeenCalled()
    expect(m.showErrorModal).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Not confirmed" }),
    )
    expect(m.openPanel).toHaveBeenCalled()
    expect(container.textContent).toBe("Activity")
  })

  it("reports a failed attempt without also reporting cancellation on exit", async () => {
    m.pay.mockRejectedValue(new Error("Failed"))
    await click("Send")
    await act(async () => root.render(null))
    expect(m.fireEvent).toHaveBeenCalledWith("action_failed", expect.anything())
    expect(m.fireEvent).not.toHaveBeenCalledWith("proving_cancelled", expect.anything())
  })

  it("an ordinary error with an abort-shaped cause is a failure, not a cancel", async () => {
    m.pay.mockRejectedValue(new Error("Send failed", { cause: makeAbortError() }))
    await click("Send")
    expect(m.progress.fail).toHaveBeenCalledWith("Send failed")
    expect(m.progress.cancel).not.toHaveBeenCalled()
    expect(button("Send")).toBeDefined()
  })

  it("offers no Cancel once the send is being sent, and its failure stays a failure", async () => {
    let fail!: (error: Error) => void
    asFlow(async (operationId) => {
      const op = startOperation("send", operationId)
      markSending(op.context)
      try {
        await new Promise((_, reject) => {
          fail = reject
        })
      } finally {
        op.end()
      }
    })
    await click("Send")
    expect(button("Cancel")?.disabled).toBe(true)

    await act(async () => fail(new Error("Send failed")))
    expect(m.progress.fail).toHaveBeenCalledWith("Send failed")
    expect(m.fireEvent).toHaveBeenCalledWith("action_failed", expect.anything())
    await act(async () => root.render(null))
    expect(m.fireEvent).not.toHaveBeenCalledWith("proving_cancelled", expect.anything())
  })
})
