/**
 * Guards: /claim resumes a funded registration, starting the token only for a link-funded one, and
 * reads a retired address's balance before it says what the address holds.
 */
import { act, Component, type ReactNode } from "react"
import type { Root } from "react-dom/client"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { memoryStore, type PendingRegistrationRecord } from "@obsidion/front-core"
import { closeTestSession, pageRoot } from "../../support/page"

async function reactMock(
  importOriginal: () => Promise<typeof import("@obsidion/front-core/react")>,
) {
  return {
    ...(await importOriginal()),
    useScreener: () => ({ screen: async () => ({ compliant: true }) }),
  }
}
vi.mock("@obsidion/front-core/react", reactMock) // debt-check-ignore: the root mock, moved with useScreener
vi.mock("../../../src/config/oxideTuple", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/config/oxideTuple")>()),
  l1PublicClient: () => ({ readContract: async () => 0n }),
}))
vi.mock("../../../src/session/useL1Wallet", () => ({
  useL1Wallet: () => ({ account: null, walletName: null, connect: vi.fn() }),
}))
vi.mock("../../../src/session/l1Wallet", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/session/l1Wallet")>()),
  getL1Clients: vi.fn(),
}))
vi.mock("../../../src/ui/parts/screening", () => ({
  ScreeningNotice: () => null,
  useScreenedAddress: () => ({ verdict: null, cleared: true, rescreen: vi.fn() }),
}))
// The DS drags in liquid-glass optics jsdom can't render; these tests are about what mounts.
vi.mock("@obsidion/web-ds", () => ({
  DoubleCheckIcon: () => null,
  Icon: () => null,
  Spinner: () => null,
  Card: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  PrimaryGradientButton: ({ title, onClick }: { title: string; onClick?: () => void }) => (
    <button onClick={onClick}>{title}</button>
  ),
  TextField: ({ value, placeholder }: { value: string; placeholder?: string }) => (
    <input placeholder={placeholder} value={value} readOnly />
  ),
  GradientHeroCard: ({ title, subtitle }: { title?: ReactNode; subtitle?: ReactNode }) => (
    <div>
      {title}
      {subtitle}
    </div>
  ),
  GradientInitialAvatar: () => null,
  GradientText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  GradientSpinner: () => null,
  ConfirmationSheetDetailRow: ({ label, value }: { label: ReactNode; value: ReactNode }) => (
    <div>
      {label}
      {value}
    </div>
  ),
  IconCircle: () => null,
  AuroraBackground: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  TopNavIconButton: ({ onClick, ariaLabel }: { onClick?: () => void; ariaLabel?: string }) => (
    <button aria-label={ariaLabel} onClick={onClick}>
      x
    </button>
  ),
  NumberedStepRow: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}))

const { ClaimRoute } = await import("../../../src/ui/paylink/PaylinkOnboardingScreen")
const { seedRegistration } = await import("../../support/registrationFixtures")
const { seedOnboarded } = await import("../../support/identity")
const { default: onboardingCopy } = await import(
  "@obsidion/wallet-features/onboarding/OnboardingScreen/OnboardingScreen.copy"
)
const { fmt } = await import("../../../src/lib/fmt")

const ACCOUNT = "0x00000000000000000000000000000000000000aa"
const L2_ADDRESS = `0x${"cd".repeat(32)}`

/** An open reservation at its pending step, funded by a payment link or by an external deposit. */
async function seedPending(
  funding: "paylink" | "external",
  over: Partial<PendingRegistrationRecord> = {},
) {
  await seedRegistration({
    account: ACCOUNT,
    tag: "taga",
    nameHash: `0x${"77".repeat(32)}`,
    l2Address: L2_ADDRESS,
    r1Key: { qx: `0x${"a1".repeat(32)}`, qy: `0x${"a2".repeat(32)}` },
    credentialId: "Y3JlZC1pZC0wMDE",
    l1ChainId: 11155111,
    sipaAddress: "0x00000000000000000000000000000000000000c3",
    fee: "500000000000000000",
    beneficiary: ACCOUNT,
    depositToken: "0x00000000000000000000000000000000000000d4",
    broadcast: true,
    phase: "awaiting_deposit",
    retries: 0,
    startTime: Date.now(),
    ...over,
    terms: {
      deadline: Math.floor(Date.now() / 1000) + 7200,
      fee: "500000000000000000",
      minDeposit: "0",
      feeWaived: true,
      ...(funding === "paylink" ? { paylinkFunded: true, paylinkId: "id:paylink-frag" } : {}),
    },
  } as PendingRegistrationRecord)
}

/** Catches what a subtree throws; the app's root boundary would show "failed to start". */
class Boundary extends Component<{ children: ReactNode }, { error?: Error }> {
  state: { error?: Error } = {}
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  render() {
    return this.state.error ? (
      <div data-testid="crash">{this.state.error.message}</div>
    ) : (
      this.props.children
    )
  }
}

let container: HTMLDivElement
let root: Root

const { openTestSession } = await import("../../support/session")
/** Whether a host asked for the session's token and co-signer. */
let started: () => boolean
let session: ReturnType<typeof openTestSession>
beforeEach(async () => {
  // The page's wallet is up; the token and co-signer build only when a host asks.
  session = openTestSession({ wallet: { wallet: true, networkId: "0xrollup" }, sweepFee: 0n })
  started = () => session.assetsWanted.get()
  await session.registrations.ready
})
afterEach(closeTestSession)

beforeEach(async () => {
  vi.clearAllMocks()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear()
  sessionStorage.clear()
  container = document.createElement("div")
  document.body.appendChild(container)
  root = pageRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

const render = (path: string, element: ReactNode) =>
  act(async () => {
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path={path.startsWith("/claim") ? "/claim/:handle?" : path} element={element} />
        </Routes>
      </MemoryRouter>,
    )
  })

const crash = () => container.querySelector('[data-testid="crash"]')?.textContent ?? null

describe("the signup wizard with the token started", () => {
  it("/claim starts the token only to resume a registration a payment link funds", async () => {
    await seedPending("paylink")
    await render(
      "/claim/taga",
      <Boundary>
        <ClaimRoute />
      </Boundary>,
    )
    expect(crash()).toBeNull()
    expect(container.textContent).toContain("@taga")
    expect(started()).toBe(true)
  })

  it("/claim hands an externally funded registration to sign-in without the token", async () => {
    await seedPending("external")
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={["/claim/taga"]}>
          <Routes>
            <Route
              path="/claim/:handle?"
              element={
                <Boundary>
                  <ClaimRoute />
                </Boundary>
              }
            />
            <Route path="/enter" element={<div>sign-in</div>} />
          </Routes>
        </MemoryRouter>,
      )
    })
    expect(crash()).toBeNull()
    // No passkey here holds its key: sign-in brings it back and opens the deposit sheet.
    await vi.waitFor(() => expect(container.textContent).toBe("sign-in"))
    expect(started()).toBe(false)
  })

  it("/claim shows the pending step's retry when the hand-off's entry fails, and the retry hands it on", async () => {
    await seedPending("external")
    const save = vi
      .spyOn(session.page.platform.session, "saveIdentity")
      .mockRejectedValueOnce(new Error("the database refused the write"))
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={["/claim/taga"]}>
          <Routes>
            <Route
              path="/claim/:handle?"
              element={
                <Boundary>
                  <ClaimRoute />
                </Boundary>
              }
            />
            <Route path="/enter" element={<div>sign-in</div>} />
          </Routes>
        </MemoryRouter>,
      )
    })
    const retry = () =>
      [...container.querySelectorAll("button")].find(
        (b) => b.textContent === onboardingCopy.retryEnter,
      )
    // The failed entry stops the hand-off: the step shows, with its retry, instead of a loader.
    await vi.waitFor(() => expect(retry()).toBeDefined())
    expect(save).toHaveBeenCalledOnce()
    // The retry enters again; with no key here, sign-in brings it back and opens the deposit sheet.
    await act(async () => retry()!.click())
    await vi.waitFor(() => expect(container.textContent).toBe("sign-in"))
    expect(save).toHaveBeenCalledTimes(2)
  })
})

describe("the pending step of a registration that needs a check", () => {
  it("keeps Check again and Retry for a stalled publish", async () => {
    await seedOnboarded({ handle: "taga", address: L2_ADDRESS }, "localhost")
    await seedPending("external", {
      broadcast: false,
      retries: 3,
      startTime: Date.now() - 6 * 60_000,
    })
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={["/claim/taga"]}>
          <Routes>
            <Route
              path="/claim/:handle?"
              element={
                <Boundary>
                  <ClaimRoute />
                </Boundary>
              }
            />
            <Route path="/" element={<div>home</div>} />
            <Route path="/enter" element={<div>sign-in</div>} />
          </Routes>
        </MemoryRouter>,
      )
    })
    expect(crash()).toBeNull()
    const button = (name: string) =>
      [...container.querySelectorAll("button")].find((b) => b.textContent === name)
    await vi.waitFor(() => expect(button("Check again")).toBeDefined())
    expect(button("Retry")).toBeDefined()
  })

  it("shows the step, not a loader, when this browser's deposits can't be read", async () => {
    // The deposits' load failed, so the registration's stage stays unknown.
    const failed = memoryStore({ records: [], loaded: false, failed: true })
    Object.defineProperty(session, "sipaDeposits", {
      configurable: true,
      value: { ...session.sipaDeposits, view: failed.readonly },
    })
    await seedOnboarded({ handle: "taga", address: L2_ADDRESS }, "localhost")
    await seedPending("external", {
      broadcast: false,
      retries: 3,
      startTime: Date.now() - 6 * 60_000,
    })
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={["/claim/taga"]}>
          <Routes>
            <Route
              path="/claim/:handle?"
              element={
                <Boundary>
                  <ClaimRoute />
                </Boundary>
              }
            />
            <Route path="/" element={<div>home</div>} />
            <Route path="/enter" element={<div>sign-in</div>} />
          </Routes>
        </MemoryRouter>,
      )
    })
    expect(crash()).toBeNull()
    const button = (name: string) =>
      [...container.querySelectorAll("button")].find((b) => b.textContent === name)
    await vi.waitFor(() => expect(button("Check again")).toBeDefined())
  })
})

describe("the retired pending step", () => {
  it("says it is checking the address until its balance is read", async () => {
    await seedPending("external", { retiredAt: Date.now() })
    await render(
      "/claim/taga",
      <Boundary>
        <ClaimRoute />
      </Boundary>,
    )
    expect(crash()).toBeNull()
    expect(container.textContent).toContain(
      fmt(onboardingCopy.pendingBody.retiredUnread, { tag: "taga" }),
    )
    expect(container.textContent).not.toContain(
      fmt(onboardingCopy.pendingBody.retiredEmpty, { tag: "taga" }),
    )
  })

  it("stays on the pending step for a signed-in wallet rather than open the deposit sheet", async () => {
    await seedOnboarded({ handle: "taga", address: L2_ADDRESS }, "localhost")
    await seedPending("external", { retiredAt: Date.now() })
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={["/claim/taga"]}>
          <Routes>
            <Route
              path="/claim/:handle?"
              element={
                <Boundary>
                  <ClaimRoute />
                </Boundary>
              }
            />
            <Route path="/" element={<div>home</div>} />
            <Route path="/enter" element={<div>sign-in</div>} />
          </Routes>
        </MemoryRouter>,
      )
    })
    expect(crash()).toBeNull()
    await vi.waitFor(() =>
      expect(container.textContent).toContain(
        fmt(onboardingCopy.pendingBody.retiredUnread, { tag: "taga" }),
      ),
    )
    expect(container.textContent).not.toBe("home")
  })
})
