/**
 * The shell's Log out refuses while a registration claim is in flight, its theme control writes the
 * page theme, and its tab bar switches tabs through the press guard, even while the upgrade check
 * runs. The view decides all three, so they are pinned here.
 */
import { act, type ReactNode } from "react"
import {
  seedDeviceKeys,
  testPage,
  testCore,
  closeTestSession,
  pageRoot,
  openedTestSession,
} from "../support/page"
import type { Root } from "react-dom/client"
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { saveSetting } from "../../src/platform/storage/deviceKeys"

const state = vi.hoisted(() => ({
  unlocked: true,
  handle: "alice" as string | undefined,
  owed: false,
  onboarded: true,
  launcher: false,
  phone: true,
  listeners: new Set<() => void>(),
  logout: vi.fn(),
  /** Actions that must wait for the upgrade, and every action a press asked for. */
  upgrade: new Set<string>(),
  asked: [] as string[],
  /** Presses go through the real press guard, which reads the session's upgrade check. */
  realGuard: false,
  /** How many times the upgrade sheet was asked for, as of the last render. */
  sheets: 0,
  /** The tab bar's change handler from the last render. */
  onTabChange: null as ((name: string, change: { replace: boolean }) => boolean | void) | null,
  /** The router's path from the last render, and a Back press. */
  path: "",
  back: null as (() => void) | null,
}))
/** Presses run unless the action waits for the upgrade, or go through the real guard. */
async function actionGuardMock(importOriginal: <T>() => Promise<T>) {
  const real = await importOriginal<
    typeof import("../../../wallet-features/src/flows/actionGuard")
  >()
  return {
    ...real,
    openActionGuard: (
      ...args: Parameters<typeof real.openActionGuard>
    ): ReturnType<typeof real.openActionGuard> => {
      const guard = real.openActionGuard(...args)
      return {
        ...guard,
        press: (action, run, options) => {
          state.asked.push(action)
          if (state.realGuard) guard.press(action, run, options)
          else if (!state.upgrade.has(action)) run()
        },
      }
    },
  }
}
vi.mock("../../../wallet-features/src/flows/actionGuard", actionGuardMock) // debt-check-ignore: the base mocked useActionGuard in flows/useActionGate.ts, now openActionGuard in flows/actionGuard.ts
vi.mock(
  "../../../wallet-features/src/flows/registration/useOpenRegistration",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../wallet-features/src/flows/registration/useOpenRegistration")
    >()),
    useRegistrationTagChangeable: () => false,
    useNameClaimPending: () => false,
    useRegistrationDepositOwed: () => state.owed,
  }),
)
vi.mock("@zkmoney/design-system", () => ({
  GradientInitialAvatar: () => null,
  Icon: () => null,
  Toast: ({ message, onDismiss }: { message: string; onDismiss: () => void }) => (
    <div data-testid="toast">
      {message}
      <button onClick={onDismiss}>Dismiss toast</button>
    </div>
  ),
  Spinner: () => null,
  TabBar: ({ onTabChange }: { onTabChange: typeof state.onTabChange }) => {
    state.onTabChange = onTabChange
    return null
  },
  TopNavIconButton: ({ ariaLabel, onClick }: { ariaLabel: string; onClick: () => void }) => (
    <button aria-label={ariaLabel} onClick={onClick} />
  ),
  ZkMoneyRoot: ({ children }: { children: ReactNode }) => children,
}))
const fakeAuth = () => ({ getSecretKey: async () => new Uint8Array([1]) })
vi.mock("../../src/platform/desktopBridge", () => ({
  getDesktopL1Bridge: () => (state.launcher ? { l1SubmitPath: "/bridge" } : null),
}))
function scannerModalMock() {
  return {
    ScannerModal: ({ onClose }: { onClose: () => void }) => (
      <div role="dialog" aria-label="Scan QR code">
        <button onClick={onClose}>Close scanner</button>
      </div>
    ),
  }
}
vi.mock("../../src/ui/scan/ScannerModal/ScannerModal", scannerModalMock) // debt-check-ignore: the base mocked the same component at ui/scan/ScannerModal.tsx, now in its folder
vi.mock("@zkmoney/wallet-features/flows/identity/logout", () => ({ logout: state.logout })) // debt-check-ignore: the base mocked web's features/identity/logout.ts, now in wallet-features
vi.mock("../../src/ui/contacts/TagSearchBar", () => ({
  TagSearchBar: ({
    autoFocus,
    onDismiss,
    placeholder,
  }: {
    autoFocus?: boolean
    onDismiss?: () => void
    placeholder?: string
  }) => (
    <input
      aria-label="Search @tag"
      autoFocus={autoFocus}
      placeholder={placeholder}
      onKeyDown={(e) => e.key === "Escape" && onDismiss?.()}
    />
  ),
}))
vi.mock("../../src/ui/parts/LogoutModal", () => ({
  LogoutModal: ({ onConfirm }: { onConfirm: () => void }) => (
    <div role="dialog" aria-label="Log out">
      <button onClick={onConfirm}>Confirm logout</button>
    </div>
  ),
}))
vi.mock("../../src/ui/parts/LogoutBlockedModal", () => ({
  LogoutBlockedModal: ({ onClose }: { onClose: () => void }) => (
    <div role="dialog" aria-label="Registration in progress">
      <button onClick={onClose}>OK</button>
    </div>
  ),
}))
import { SidebarLayout } from "../../src/ui/shell/AppShell/AppShell"
import { activeNamespace, switchSession } from "../../src/session/session"
import shellCopy from "../../src/ui/shell/AppShell/AppShell.copy"
import { pageSessionDeps } from "../../src/app/sessionDeps"
import { openTestSession } from "../support/session"
import { seedOnboarded, setIdentity } from "../support/identity"
import { pendingRecord, seedRegistration } from "../support/registrationFixtures"
import { ESCALATION_MAX_AGE_MS } from "@zkmoney/front-core"
import { REQUESTS_PATH } from "@zkmoney/wallet-features/requests/nonContactView"
import { useMigrationDialogRequest } from "@zkmoney/wallet-features/flows/migration/useMigrationDialog"

const ADDRESS = "0x123"

/** The session's identity, and the passkey record that entered it while `state.onboarded`. */
async function seedIdentityState() {
  const identity = { handle: state.handle, address: ADDRESS }
  if (state.onboarded) return seedOnboarded(identity, "localhost")
  await setIdentity(identity)
  await seedDeviceKeys({ passkeyMap: null })
}

const deviceDb = testPage().database

let host: HTMLDivElement
let root: Root
const button = (label: string) =>
  [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => (b.getAttribute("aria-label") ?? b.textContent) === label,
  )!
const click = (label: string) =>
  act(() => {
    button(label).focus()
    button(label).click()
  })
const menu = () => host.querySelector<HTMLDialogElement>("dialog")
function Location() {
  const navigate = useNavigate()
  state.path = useLocation().pathname
  state.back = () => navigate(-1)
  state.sheets = useMigrationDialogRequest()
  return null
}
let session: ReturnType<typeof openTestSession>
const render = () =>
  act(() => {
    // The session's account: unlocked, or its own, which stays locked.
    session = openTestSession({ auth: fakeAuth(), account: state.unlocked ? {} : undefined })
    root.render(
      <MemoryRouter>
        <Routes>
          <Route element={<SidebarLayout />}>
            <Route path="*" element={<Location />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    )
  })
beforeEach(async () => {
  // The analytics question was answered, so the shell renders without it.
  await saveSetting(deviceDb, "analyticsConsent", false)
  state.upgrade = new Set()
  state.asked = []
  state.realGuard = false
  state.phone = true
  state.unlocked = true
  state.handle = "alice"
  state.owed = false
  state.onboarded = true
  state.launcher = false
  state.listeners.clear()
  state.logout.mockClear()
  // The bell over this suite's operations, with no records and no notification state.
  const { bell, milestones } = switchSession(
    activeNamespace(testCore().device),
    pageSessionDeps(testPage(fakeAuth())),
  )
  // Booted to the bell's milestones: its list is complete, so new entries toast.
  milestones.mark("firstBalance")
  milestones.mark("depositsReplayed")
  milestones.mark("historyAtHead")
  await vi.waitFor(() => expect(bell.get().sources.loaded).toBe(true))
  await seedIdentityState()
  vi.stubGlobal("matchMedia", () => ({
    get matches() {
      return state.phone
    },
    addEventListener: (_: string, fn: () => void) => state.listeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => state.listeners.delete(fn),
  }))
  // Browser checks cover native focus containment, which jsdom does not implement.
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList)
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
  host = document.createElement("div")
  document.body.append(host)
  root = pageRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.documentElement.style.overflow = ""
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  closeTestSession()
})

describe("logout gate", () => {
  const dialog = (label: string) => host.querySelector(`[role="dialog"][aria-label="${label}"]`)
  const openLogout = () => {
    click("Open menu")
    click("Log out")
  }
  /** The menu unmounts once its animations have ended: jsdom runs none, so on the next microtask. */
  const menuClosed = () => act(async () => {})
  /** A claim for the signed-in account under another tag, opened now: it holds logout. */
  const claimInFlight = () => act(() => seedRegistration(pendingRecord({ l2Address: ADDRESS })))
  /** The claim confirms, which the shell re-renders on. */
  const claimSettles = () =>
    act(() => seedRegistration(pendingRecord({ l2Address: ADDRESS, phase: "confirmed" })))
  /** The claim outlives its retries and no longer holds logout, which nothing re-renders on. */
  const claimEscalates = () => vi.setSystemTime(Date.now() + ESCALATION_MAX_AGE_MS + 1)
  afterEach(() => vi.useRealTimers())

  it("confirms and logs out when no claim is in flight", async () => {
    render()
    openLogout()
    await menuClosed()
    expect(menu()).toBeNull()
    expect(dialog("Log out")).not.toBeNull()
    expect(dialog("Registration in progress")).toBeNull()
    click("Confirm logout")
    expect(state.logout).toHaveBeenCalledTimes(1)
  })

  it("refuses while a claim is in flight and never reaches logout", async () => {
    render()
    await claimInFlight()
    openLogout()
    await menuClosed()
    expect(menu()).toBeNull()
    expect(dialog("Registration in progress")).not.toBeNull()
    expect(dialog("Log out")).toBeNull()
    click("OK")
    expect(host.querySelector('[role="dialog"]')).toBeNull()
    expect(state.logout).not.toHaveBeenCalled()
  })

  it("reads the claim at the click, not at the last render", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    render()
    click("Open menu")
    await claimInFlight()
    click("Log out")
    expect(dialog("Registration in progress")).not.toBeNull()
    click("OK")
    click("Open menu")
    claimEscalates()
    click("Log out")
    expect(dialog("Log out")).not.toBeNull()
  })

  it("keeps the open popup when the claim settles underneath it", async () => {
    render()
    await claimInFlight()
    openLogout()
    await claimSettles()
    render()
    expect(dialog("Registration in progress")).not.toBeNull()
    expect(dialog("Log out")).toBeNull()
    click("OK")
    openLogout()
    expect(dialog("Log out")).not.toBeNull()
  })

  it("leaves a locked wallet's Log out alone even with a claim in flight", async () => {
    state.unlocked = false
    render()
    await claimInFlight()
    openLogout()
    expect(dialog("Log out")).not.toBeNull()
    click("Confirm logout")
    expect(state.logout).toHaveBeenCalledTimes(1)
  })
})

describe("theme control", () => {
  it("switches the page theme from the phone menu, naming the theme it switches to", () => {
    render()
    const theme = openedTestSession()!.page.theme.current
    click(shellCopy.openMenu)
    click(shellCopy.theme.light)
    expect(theme.get()).toBe("light")
    click(shellCopy.theme.dark)
    expect(theme.get()).toBe("dark")
  })
})

describe("tab bar", () => {
  /** Asks the tab bar's handler for a tab, as a tap does; true when the bar should buzz. */
  const change = (path: string, replace = false) => {
    let changed: boolean | void = undefined
    act(() => {
      changed = state.onTabChange!(path, { replace })
    })
    return changed
  }
  const back = () => act(() => state.back!())

  it("counts a tab change only when the guard lets it through", () => {
    state.upgrade.add("withdraw")
    render()
    expect(change("/send")).toBe(true)
    expect(change("/withdraw")).toBe(false)
    expect(state.asked).toEqual(["send", "withdraw"])
  })

  it("counts the activation gate's redirect to Deposit only when it leaves another tab", () => {
    state.owed = true
    render()
    expect(change("/send")).toBe(true)
    expect(change("/withdraw")).toBe(false)
  })

  it("leaves one history entry per drag, through the guard and a plain navigation", () => {
    render()
    change("/send")
    change("/requests", true)
    change("/", true)
    expect(state.asked).toEqual(["send", "requests"])
    back()
    expect(state.path).toBe("/")
  })

  it("switches tabs before the upgrade check answers, while a Receive press waits in the sheet", () => {
    state.realGuard = true
    render()
    const before = state.sheets
    click(shellCopy.openMenu)
    click(shellCopy.receiveCode)
    expect(state.path).toBe("/")
    expect(state.sheets).toBe(before + 1)
    expect(change(REQUESTS_PATH)).toBe(true)
    expect(state.path).toBe(REQUESTS_PATH)
    expect(state.sheets).toBe(before + 1)
  })

  it("opens Home's deposit sheet for an owed registration that needs no check", async () => {
    state.owed = true
    const record = pendingRecord({ terms: { deadline: 9_999_999_999, proverTip: "0" } })
    await setIdentity({
      handle: record.tag,
      address: record.l2Address,
      claimedAt: 1,
      pending: true,
    })
    await seedRegistration(record)
    render()
    await act(() => session.withdrawals.all())
    await vi.waitFor(() => expect(session.owedRegistration.get()?.needsCheck).toBe(false))
    change("/send")
    expect(state.path).toBe("/")
    expect(session.page.depositSheet.get()).toBe(true)
  })

  it("leaves one history entry per drag that the activation gate redirects", () => {
    state.owed = true
    render()
    change("/send")
    change("/withdraw", true)
    expect(state.path).toBe("/deposit")
    back()
    expect(state.path).toBe("/")
  })
})
