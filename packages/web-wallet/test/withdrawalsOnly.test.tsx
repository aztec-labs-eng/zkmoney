import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { Link, MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  assertOperationBeforeCutoff,
  useWithdrawalsOnly,
  withdrawalsOnly,
  WITHDRAWALS_ONLY_AT,
} from "../src/features/withdrawalsOnly"
import {
  WithdrawalsOnlyBanner,
  WithdrawalsOnlyGate,
  WithdrawalsOnlyRoutes,
} from "../src/features/WithdrawalsOnlyNotice"

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(WITHDRAWALS_ONLY_AT - 1_000)
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

describe("the UTC cutoff", () => {
  it.each([
    [WITHDRAWALS_ONLY_AT - 1, false],
    [WITHDRAWALS_ONLY_AT, true],
    [WITHDRAWALS_ONLY_AT + 1, true],
  ])("restricts at %s: %s", (now, restricted) => {
    expect(withdrawalsOnly(now)).toBe(restricted)
  })

  it("updates an open tab at the deadline without a reload", () => {
    function Tab() {
      return <span>{useWithdrawalsOnly() ? "restricted" : "open"}</span>
    }
    act(() => root.render(<Tab />))
    expect(host.textContent).toBe("open")
    act(() => vi.advanceTimersByTime(1_000))
    expect(host.textContent).toBe("restricted")
    act(() => root.unmount())
    expect(vi.getTimerCount()).toBe(0)
    root = createRoot(host)
  })

  it.each(["focus", "pageshow", "visibilitychange"])(
    "rechecks on %s even when the cutoff timer did not run",
    (event) => {
      act(() =>
        root.render(
          <MemoryRouter>
            <WithdrawalsOnlyBanner />
          </MemoryRouter>,
        ),
      )
      expect(host.textContent).toBe("")
      vi.setSystemTime(WITHDRAWALS_ONLY_AT + 60_000)
      act(() => (event === "visibilitychange" ? document : window).dispatchEvent(new Event(event)))
      expect(host.textContent).toContain("Withdrawals only")
      expect(host.querySelector("a")?.getAttribute("href")).toBe("/withdraw")
    },
  )

  it.each([
    "send",
    "deposit",
    "paylink-create",
    "paylink-claim",
    "paylink-reclaim",
    "request-link",
    "migration",
    "migration-arrival",
    "savings",
  ])("refuses %s at the deadline", (flow) => {
    expect(() => assertOperationBeforeCutoff(flow)).not.toThrow()
    vi.setSystemTime(WITHDRAWALS_ONLY_AT)
    expect(() => assertOperationBeforeCutoff(flow)).toThrow("maintenance")
  })

  it.each(["withdraw", "paylink-claim-l1"])("keeps %s available", (flow) => {
    vi.setSystemTime(WITHDRAWALS_ONLY_AT + 1)
    expect(() => assertOperationBeforeCutoff(flow)).not.toThrow()
  })
})

describe("maintenance notices", () => {
  it("replaces a pre-opened form at the cutoff and offers withdrawals", () => {
    act(() =>
      root.render(
        <MemoryRouter>
          <WithdrawalsOnlyGate>
            <form>
              <button>Confirm deposit</button>
            </form>
          </WithdrawalsOnlyGate>
        </MemoryRouter>,
      ),
    )
    expect(host.querySelector("form")).not.toBeNull()
    act(() => vi.advanceTimersByTime(1_000))
    expect(host.querySelector("form")).toBeNull()
    expect(host.textContent).toContain("maintenance")
    expect(host.querySelector('a[href="/withdraw"]')).not.toBeNull()
    expect(host.querySelector('a[href="/enter"]')).not.toBeNull()
  })

  it.each(["/send", "/contacts/alice/send", "/pay/alice", "/request", "/claim", "/claim/alice"])(
    "blocks the direct link %s and a tab already on it",
    (path) => {
      const page = (
        <MemoryRouter initialEntries={[path]}>
          <WithdrawalsOnlyRoutes>
            <button>Start payment</button>
          </WithdrawalsOnlyRoutes>
        </MemoryRouter>
      )
      act(() => root.render(page))
      expect(host.textContent).toContain("Start payment")
      act(() => vi.advanceTimersByTime(1_000))
      expect(host.textContent).not.toContain("Start payment")
      expect(host.textContent).toContain("Deposits and payments are disabled")
      act(() => root.unmount())
      root = createRoot(host)
      act(() => root.render(page))
      expect(host.textContent).not.toContain("Start payment")
    },
  )

  it.each([
    "/",
    "/enter",
    "/withdraw",
    "/withdraw/existing",
    "/withdraw/fresh",
    "/withdraw/etherfi",
    "/savings",
    "/settings",
    "/activity",
    "/contacts/alice",
    "/link",
  ])("preserves withdrawal or viewing route %s", (path) => {
    vi.setSystemTime(WITHDRAWALS_ONLY_AT)
    act(() =>
      root.render(
        <MemoryRouter initialEntries={[path]}>
          <WithdrawalsOnlyRoutes>
            <Link to="/withdraw">Wallet content</Link>
          </WithdrawalsOnlyRoutes>
        </MemoryRouter>,
      ),
    )
    expect(host.textContent).toBe("Wallet content")
  })
})
