import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter, Routes, Route, useLocation } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent } from "../src/lib/analytics"
import { provingProgress } from "@obsidion/proving-progress"

let location: ReturnType<typeof useLocation>
function LocationProbe() {
  location = useLocation()
  return null
}
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useAssetContext: () => ({ teeSignerError: null }),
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
/** The product switch, off as shipped; the stale-intent case flips it on to reach the controls. */
const policy = vi.hoisted(() => ({ enabled: false }))
vi.mock("../src/config/features", () => ({
  get emailPaylinksEnabled() {
    return policy.enabled
  },
}))
vi.mock("@obsidion/web-ds", () => ({
  ConfirmationSheetDetailRow: ({ label, value }: { label: string; value: string }) => (
    <div data-testid={`row-${label}`}>{value}</div>
  ),
  GradientSpinner: () => null,
  GradientToggle: ({ isOn, onChange }: { isOn: boolean; onChange: (on: boolean) => void }) => (
    <button role="switch" aria-checked={isOn} onClick={() => onChange(!isOn)}>
      toggle
    </button>
  ),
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
const progress = { stage: vi.fn(), done: vi.fn(), fail: vi.fn(), cancel: vi.fn() }
const trackCreateProgress = vi.fn((_summary: string) => progress)
vi.mock("../src/features/notifications/txProgress", () => ({
  trackCreateProgress: (summary: string) => trackCreateProgress(summary),
}))

type Stage = (s: string) => void
type Opts = { onLink?: (l: unknown) => void; voucher?: boolean }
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

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

describe("NewLinkScreen", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(async () => {
    policy.enabled = false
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
    expect(trackCreateProgress).toHaveBeenCalledWith(expect.stringContaining("paylink"))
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
    let continueCreate!: () => void
    createSponsoredLink.mockImplementation(async (_deps, _amount, onStage) => {
      onStage("building")
      await new Promise<void>((resolve) => {
        continueCreate = resolve
      })
      onStage("proving")
      return { ...link, txHash: "0xcreate" }
    })
    await reachCreate()
    await act(async () => button("Create paylink")?.click())
    expect(button("Cancel")?.disabled).toBe(false)
    await act(async () => button("Cancel")?.click())
    await act(async () => continueCreate())
    expect(progress.cancel).toHaveBeenCalled()
    expect(button("Create paylink")).toBeDefined()
    await act(async () => root.render(null))
    expect(
      vi.mocked(fireEvent).mock.calls.filter(([name]) => name === "proving_cancelled"),
    ).toEqual([["proving_cancelled", { flow: "paylink-create", stage: "building" }]])
  })
  it("preserves a failure after a Cancel click that was too late to abort", async () => {
    let advance!: Stage
    let rejectCreate!: (error: Error) => void
    createSponsoredLink.mockImplementation((_deps, _amount, onStage) => {
      advance = onStage
      return new Promise((_, reject) => {
        rejectCreate = reject
      }) as never
    })
    await reachCreate()
    await act(async () => button("Create paylink")!.click())
    const cancel = button("Cancel")!
    expect(cancel.disabled).toBe(false)
    const error = new Error("Create failed")
    await act(async () => {
      advance("proving")
      // React has not yet removed the Cancel handler for the new stage.
      cancel.click()
      rejectCreate(error)
    })
    expect(progress.fail).toHaveBeenCalledWith("Create failed")
    expect(showReportableError).toHaveBeenCalledWith(error, "paylink:create")
    await act(async () => root.render(null))
    expect(fireEvent).not.toHaveBeenCalledWith("proving_cancelled", expect.anything())
  })

  describe("email paylinks off", () => {
    it("offers no protect controls, and creates a bearer link with no email", async () => {
      await act(async () => setInput("25"))
      await act(async () => button("Next")?.click())
      expect(container.textContent).not.toContain("Protect payment")
      expect(container.textContent).not.toContain("Require email to claim")
      expect(container.querySelector('[role="switch"]')).toBeNull()
      await act(async () => button("Confirm")?.click())
      expect(container.querySelector('[data-testid="row-Validation"]')).toBeNull()
      await act(async () => button("Create paylink")?.click())
      expect(createSponsoredLink).toHaveBeenCalledOnce()
      expect(createSponsoredLink.mock.calls[0]![3]).toMatchObject({ email: undefined })
    })

    it("refuses an email intent left behind rather than creating a bearer link", async () => {
      policy.enabled = true
      await act(async () => setInput("25"))
      await act(async () => button("Next")?.click())
      await act(async () => container.querySelector<HTMLButtonElement>('[role="switch"]')!.click())
      await act(async () => setInput("friend@example.com"))
      await act(async () => button("Confirm")?.click())
      expect(container.querySelector('[data-testid="row-Validation"]')?.textContent).toBe(
        "friend@example.com",
      )
      policy.enabled = false
      await act(async () => button("Create paylink")?.click())
      expect(createSponsoredLink).not.toHaveBeenCalled()
      expect(trackCreateProgress).not.toHaveBeenCalled()
      expect(showErrorModal).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Email paylinks are unavailable" }),
      )
      expect(button("Create paylink")).toBeDefined()
    })
  })
})
