import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter, Routes, Route, useLocation } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent } from "../src/lib/analytics"
import { provingProgress } from "@obsidion/proving-progress"
import { makeAbortError, markSending, operationStatus, startOperation } from "@obsidion/sdk"

let location: ReturnType<typeof useLocation>
function LocationProbe() {
  location = useLocation()
  return null
}
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useBalance: () => ({
    walletAsset: { balance: 100, balanceAtomic: 100n * 10n ** 18n, decimals: 18 },
    walletBalance: "100",
    assetsLoaded: true,
  }),
  parseEscrowAmount: (s: string, d: number) => ({
    atomic: BigInt(Math.round(Number(s))) * 10n ** BigInt(d),
    human: Number(s),
  }),
}))
vi.mock("@obsidion/web-ds", () => ({
  ConfirmationSheetDetailRow: () => null,
  GradientSpinner: () => null,
  GradientToggle: () => null,
  Icon: () => null,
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
  TextField: ({ value, onChange }: { value?: string; onChange: (v: string) => void }) => (
    <input value={value ?? ""} onChange={(e) => onChange(e.target.value)} />
  ),
}))
vi.mock("../src/features/contacts/SendScreen", () => ({ SendScreen: () => null }))
vi.mock("../src/ui/PayModalChrome", () => ({ PayModalChrome: () => null }))
const deps = {}
vi.mock("../src/features/paylink/usePaylinkDeps", () => ({ usePaylinkDeps: () => deps }))
vi.mock("../src/lib/analytics", () => ({ fireEvent: vi.fn(), failureCode: () => "x" }))
const showReportableError = vi.fn()
const showErrorModal = vi.fn()
vi.mock("../src/errors/errorModal", () => ({
  showReportableError: (...a: unknown[]) => showReportableError(...a),
  showErrorModal: (...a: unknown[]) => showErrorModal(...a),
}))
const progress = {
  stage: vi.fn(),
  done: vi.fn(),
  fail: vi.fn(),
  cancel: vi.fn(),
  cancelled: vi.fn(),
  unconfirmed: vi.fn(),
}
const trackCreateProgress = vi.fn((_summary: string, _operationId?: string) => progress)
vi.mock("../src/features/notifications/txProgress", () => ({
  trackCreateProgress: (summary: string, operationId?: string) =>
    trackCreateProgress(summary, operationId),
}))

type Stage = (s: string) => void
type Opts = { onLink?: (l: unknown) => void; voucher?: boolean; operationId?: string }
const link = {
  url: "https://wallet/link#frag",
  fragment: "frag",
  amount: "25",
  status: "unclaimed",
}
const createSponsoredLink = vi.fn(
  async (_deps: unknown, _amount: string, _onStage: Stage, _opts: Opts) => ({
    ...link,
    txHash: "0xcreate",
  }),
)
const voucherAvailable = vi.fn(async () => true)
vi.mock("../src/features/paylink/sponsoredPaylink", () => ({
  voucherAvailable: () => voucherAvailable(),
  DEFAULT_CLAIM_WINDOW_DAYS: 30,
  hasPendingDeposits: () => false,
  createSponsoredLink: (...a: Parameters<typeof createSponsoredLink>) => createSponsoredLink(...a),
}))

const { NewLinkScreen } = await import("../src/features/paylink/NewLinkScreen")
const { SubmittedTxError, runUserFlow } = await import("../src/features/provingGate")

/** Runs `body` as the create flow does: it owns the screen's id until it settles. */
function asFlow(body: (opts: Opts & { operationId: string }) => Promise<unknown>) {
  createSponsoredLink.mockImplementation(
    (_deps: unknown, _amount: string, _onStage: Stage, opts: Opts) =>
      runUserFlow(() => body(opts as Opts & { operationId: string }), {
        operationId: opts.operationId,
      }) as never,
  )
}

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

describe("NewLinkScreen", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(async () => {
    voucherAvailable.mockResolvedValue(true)
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    createSponsoredLink.mockImplementation(
      async (_d: unknown, _a: string, _s: Stage, opts: Opts) => {
        opts.onLink?.(link)
        return { ...link, txHash: "0xcreate" }
      },
    )
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={["/create"]}>
          <LocationProbe />
          <Routes>
            <Route path="/create" element={<NewLinkScreen />} />
            <Route path="/activity" element={<div>Activity</div>} />
          </Routes>
        </MemoryRouter>,
      )
    })
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.clearAllMocks()
  })

  const button = (title: string) =>
    [...container.querySelectorAll("button")].find((b) => b.textContent === title)
  const setInput = (value: string) => {
    const input = container.querySelector("input")!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
    setter.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  }

  async function reachCreate() {
    await act(async () => setInput("25"))
    await act(async () => button("Next")?.click())
    await act(async () => button("Confirm")?.click())
    expect(button("Create paylink")).toBeDefined()
  }

  it("leaves for the link's sheet when the passkey ceremony ends, with the deposit still proving", async () => {
    let resolveCreate!: (v: unknown) => void
    createSponsoredLink.mockImplementation(
      (_deps: unknown, _amount: string, onStage: Stage, opts: Opts) => {
        onStage("building")
        opts.onLink?.(link)
        onStage("proving")
        return new Promise((r) => {
          resolveCreate = r
        }) as never
      },
    )
    await reachCreate()
    await act(async () => button("Create paylink")?.click())
    const operationId = trackCreateProgress.mock.calls[0][1]
    expect(trackCreateProgress).toHaveBeenCalledWith(
      expect.stringContaining("paylink"),
      expect.stringMatching(/^paylink-create_/),
    )
    expect(createSponsoredLink.mock.calls[0][3]).toMatchObject({ operationId })
    expect(progress.stage.mock.calls.map(([s]) => s)).toEqual(["building", "proving"])
    expect(location.pathname).toBe("/create")

    await act(async () => provingProgress.emitSigningStart())
    expect(container.textContent).toContain("Confirm with passkey")
    await act(async () => provingProgress.emitSigningEnd())
    expect(location.pathname).toBe("/activity")
    expect(location.state).toEqual({ openPaylink: link.url })
    expect(container.textContent).toBe("Activity")
    expect(fireEvent).not.toHaveBeenCalledWith("proving_cancelled", expect.anything())

    await act(async () => resolveCreate({ ...link, txHash: "0xcreate" }))
    expect(progress.done).toHaveBeenCalledWith("0xcreate")
    expect(location.pathname).toBe("/activity")
    expect(fireEvent).not.toHaveBeenCalledWith("proving_cancelled", expect.anything())
  })

  it.each([true, false])(
    "preserves the voucher decision (%s) alongside the link hand-off",
    async (voucher) => {
      voucherAvailable.mockResolvedValue(voucher)
      await reachCreate()
      await act(async () => button("Create paylink")?.click())
      expect(createSponsoredLink).toHaveBeenCalledWith(
        deps,
        "25",
        expect.any(Function),
        expect.objectContaining({ voucher, onLink: expect.any(Function) }),
      )
      expect(progress.done).toHaveBeenCalledWith("0xcreate")
    },
  )

  it("a create that never signs hands off when it lands", async () => {
    await reachCreate()
    await act(async () => button("Create paylink")?.click())
    await act(async () => new Promise((r) => setTimeout(r)))
    expect(progress.done).toHaveBeenCalledWith("0xcreate")
    expect(location.pathname).toBe("/activity")
    expect(location.state).toEqual({ openPaylink: link.url })
    expect(container.textContent).toBe("Activity")
    expect(fireEvent).not.toHaveBeenCalledWith("proving_cancelled", expect.anything())
  })

  it("a cancelled passkey keeps the review, even with the link already prepared", async () => {
    let rejectCreate!: (e: Error) => void
    createSponsoredLink.mockImplementation(
      (_deps: unknown, _amount: string, _onStage: Stage, opts: Opts) => {
        opts.onLink?.(link)
        return new Promise((_, reject) => {
          rejectCreate = reject
        }) as never
      },
    )
    await reachCreate()
    await act(async () => button("Create paylink")?.click())
    await act(async () => provingProgress.emitSigningStart())
    await act(async () => provingProgress.emitSigningEnd(undefined, true))
    expect(location.pathname).toBe("/create")

    await act(async () => rejectCreate(new Error("NotAllowedError")))
    expect(progress.fail).toHaveBeenCalledWith("NotAllowedError")
    expect(showReportableError).toHaveBeenCalled()
    expect(button("Create paylink")).toBeDefined()
  })

  it("a failure before the hand-off fails the row and reopens the review", async () => {
    createSponsoredLink.mockRejectedValueOnce(new Error("boom"))
    await reachCreate()
    await act(async () => button("Create paylink")?.click())
    expect(progress.fail).toHaveBeenCalledWith("boom")
    expect(showReportableError).toHaveBeenCalled()
    expect(location.pathname).toBe("/create")
    expect(button("Create paylink")).toBeDefined()
  })

  it("does not report cancellation when an unsigned create completes and navigates away", async () => {
    let resolveCreate!: (value: unknown) => void
    createSponsoredLink.mockImplementation((_deps, _amount, onStage, opts) => {
      onStage("proving")
      opts.onLink?.(link)
      return new Promise((resolve) => {
        resolveCreate = resolve
      }) as never
    })
    await reachCreate()
    await act(async () => button("Create paylink")?.click())
    await act(async () => resolveCreate({ ...link, txHash: "0xcreate" }))
    expect(progress.done).toHaveBeenCalledWith("0xcreate")
    expect(location.pathname).toBe("/activity")
    expect(fireEvent).not.toHaveBeenCalledWith("proving_cancelled", expect.anything())
  })

  it("reports an accepted Cancel once while returning to confirmation", async () => {
    let finishPrework!: () => void
    asFlow(async ({ operationId }) => {
      await new Promise<void>((resolve) => {
        finishPrework = resolve
      })
      // The runner refuses an operation cancelled before it opens.
      if (operationStatus(operationId).cancelled) throw new Error("refused")
      return { ...link, txHash: "0xcreate" }
    })
    await reachCreate()
    await act(async () => button("Create paylink")?.click())
    expect(button("Cancel")?.disabled).toBe(false)
    await act(async () => button("Cancel")?.click())
    expect(button("Cancelling…")?.disabled).toBe(true)
    await act(async () => finishPrework())
    expect(progress.cancel).toHaveBeenCalled()
    expect(showReportableError).not.toHaveBeenCalled()
    expect(button("Create paylink")).toBeDefined()
    await act(async () => root.render(null))
    expect(
      vi.mocked(fireEvent).mock.calls.filter(([name]) => name === "proving_cancelled"),
    ).toEqual([["proving_cancelled", { flow: "paylink-create", stage: "building" }]])
  })

  it("keeps Cancel through the passkey beat, and a cancel there keeps the review", async () => {
    asFlow(async ({ operationId, onLink }) => {
      onLink?.(link)
      const op = startOperation("paylink-create", operationId)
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
    await reachCreate()
    await act(async () => button("Create paylink")?.click())
    await act(async () => provingProgress.emitSigningStart())
    expect(container.textContent).toContain("Confirm with passkey")

    await act(async () => button("Cancel")?.click())
    expect(progress.cancel).toHaveBeenCalled()
    expect(location.pathname).toBe("/create")
    expect(button("Create paylink")).toBeDefined()
  })

  it("settles the row as cancelled when the abort lands after the hand-off", async () => {
    let rejectCreate!: (e: unknown) => void
    createSponsoredLink.mockImplementation((_d: unknown, _a: string, _s: Stage, opts: Opts) => {
      opts.onLink?.(link)
      return new Promise((_, reject) => {
        rejectCreate = reject
      }) as never
    })
    await reachCreate()
    await act(async () => button("Create paylink")?.click())
    await act(async () => provingProgress.emitSigningEnd())
    expect(location.pathname).toBe("/activity")

    await act(async () => rejectCreate(makeAbortError()))
    expect(progress.cancelled).toHaveBeenCalled()
    expect(progress.cancel).not.toHaveBeenCalled()
    expect(location.pathname).toBe("/activity")
  })

  it("a create that may have been sent settles unconfirmed and opens the link, never the review", async () => {
    const hash = `0x${"ab".repeat(32)}`
    createSponsoredLink.mockImplementation(
      async (_d: unknown, _a: string, _s: Stage, opts: Opts) => {
        opts.onLink?.(link)
        throw new SubmittedTxError(hash, new Error("timeout"))
      },
    )
    await reachCreate()
    await act(async () => button("Create paylink")?.click())
    expect(progress.unconfirmed).toHaveBeenCalledWith(hash)
    expect(showErrorModal).toHaveBeenCalledWith(expect.objectContaining({ title: "Not confirmed" }))
    expect(showReportableError).not.toHaveBeenCalled()
    expect(location.pathname).toBe("/activity")
    expect(location.state).toEqual({ openPaylink: link.url })
  })

  it("offers no Cancel once the create is being sent, and its failure stays a failure", async () => {
    let rejectCreate!: (error: Error) => void
    asFlow(async ({ operationId }) => {
      const op = startOperation("paylink-create", operationId)
      markSending(op.context)
      try {
        await new Promise((_, reject) => {
          rejectCreate = reject
        })
      } finally {
        op.end()
      }
    })
    await reachCreate()
    await act(async () => button("Create paylink")!.click())
    expect(button("Cancel")?.disabled).toBe(true)

    const error = new Error("Create failed")
    await act(async () => rejectCreate(error))
    expect(progress.fail).toHaveBeenCalledWith("Create failed")
    expect(showReportableError).toHaveBeenCalledWith(error, "paylink:create")
    await act(async () => root.render(null))
    expect(fireEvent).not.toHaveBeenCalledWith("proving_cancelled", expect.anything())
  })
})
