import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({
  phone: true,
  navigate: vi.fn(),
  openClaim: vi.fn(),
  dismissClaim: vi.fn(),
}))
vi.mock("react-router-dom", async (original) => ({
  ...(await original<typeof import("react-router-dom")>()),
  useNavigate: () => state.navigate,
}))
vi.mock("../src/ui/usePhoneLayout", () => ({ usePhoneLayout: () => state.phone }))
vi.mock("@obsidion/front-core", () => ({
  useBalance: () => ({ walletBalance: 0, balanceKnown: true }),
}))
vi.mock("@obsidion/web-ds", () => ({
  Icon: () => null,
  PrimaryGradientButton: ({ title, onClick }: { title: string; onClick: () => void }) => (
    <button onClick={onClick}>{title}</button>
  ),
  HomeQuickActionsRow: ({ actions }: { actions: { title: string; onClick: () => void }[] }) => (
    <div>
      {actions.map((a) => (
        <button key={a.title} onClick={a.onClick}>
          {a.title}
        </button>
      ))}
    </div>
  ),
}))
vi.mock("../src/features/identity/walletIdentity", () => ({
  loadWalletIdentity: () => ({ handle: "alice" }),
}))
vi.mock("../src/features/onboarding/LostRegistrationNoticeCard", () => ({
  LostRegistrationNoticeCard: () => <div>Recover registration</div>,
}))
vi.mock("../src/features/onboarding/SecureNameNoticeCard", () => ({
  SecureNameNoticeCard: () => <div>Secure name</div>,
  RegisterNameCard: () => <div>Register name</div>,
}))
vi.mock("../src/features/contacts/ShareTagModal", () => ({ ShareTagModal: () => null }))
vi.mock("../src/config/env", () => ({ getConfig: () => ({}) }))
vi.mock("../src/features/onboarding/registrationDepositSeed", () => ({
  healRegistrationDeposits: vi.fn(),
}))
vi.mock("../src/features/paylink/claimStash", () => ({ peekClaimStash: () => "claim" }))
vi.mock("../src/features/paylink/useClaimLinkFlow", () => ({
  useClaimLinkFlow: () => ({
    toast: (
      <div className="zkm-toast">
        <button onClick={state.openClaim}>Open claim</button>
        <button onClick={state.dismissClaim}>Dismiss claim</button>
      </div>
    ),
  }),
}))
vi.mock("../src/ui/prefs", () => ({ useHideBalances: () => [false, vi.fn()] }))
vi.mock("../src/ui/hooks", () => ({ writeClipboard: vi.fn() }))
vi.mock("../src/ui/screens/useActivityEntries", () => ({
  useActivityEntries: () => ({
    entries: [
      { id: "request", incomingRequest: true, node: (<div>Incoming request</div>) as ReactNode },
    ],
    hydrated: true,
  }),
}))
import { HomeScreen } from "../src/ui/screens/HomeScreen"
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  vi.clearAllMocks()
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})
const click = (label: string) =>
  act(() => [...host.querySelectorAll("button")].find((b) => b.textContent === label)!.click())
describe("phone Home rail alternatives", () => {
  it.each([true, false])("preserves payment routes and real notices with phone=%s", (phone) => {
    state.phone = phone
    act(() =>
      root.render(
        <MemoryRouter>
          <HomeScreen />
        </MemoryRouter>,
      ),
    )
    const actions = [...host.querySelectorAll("button")]
      .map((b) => b.textContent)
      .filter((t) => ["Deposit", "Receive", "Send", "Withdraw"].includes(t!))
    expect(actions).toEqual(
      phone
        ? ["Deposit", "Receive", "Send", "Withdraw"]
        : ["Deposit", "Send", "Receive", "Withdraw"],
    )
    for (const action of ["Deposit", "Receive", "Send", "Withdraw"]) {
      click(action)
      expect(state.navigate).toHaveBeenLastCalledWith(`/${action.toLowerCase()}`)
    }
    expect(host.textContent).toContain("Recover registration")
    expect(host.textContent).toContain("Secure name")
    expect(host.textContent).toContain("Register name")
    expect(host.textContent!.indexOf("Incoming request")).toBeLessThan(
      host.textContent!.indexOf("Deposit funds"),
    )
    expect(host.querySelectorAll(".zkm-toast")).toHaveLength(1)
    click("Open claim")
    click("Dismiss claim")
    expect(state.openClaim).toHaveBeenCalledTimes(1)
    expect(state.dismissClaim).toHaveBeenCalledTimes(1)
    for (const text of [
      "Invite friends",
      "iOS app release",
      "Send money via paylink",
      "Share your @tag",
    ]) {
      expect(host.textContent!.includes(text)).toBe(!phone)
    }
    expect(host.querySelector(".ww-home__rail") !== null).toBe(!phone)
  })
})
