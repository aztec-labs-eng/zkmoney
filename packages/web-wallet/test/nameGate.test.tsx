import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { isDemoMode, resetDemoFlagForTests } from "../src/dev/demoFlag"

const loadWalletIdentity = vi.fn()
vi.mock("../src/features/identity/walletIdentity", () => ({ loadWalletIdentity }))
const useSponsoredRailPending = vi.fn()
vi.mock("../src/features/onboarding/registrationRail", () => ({ useSponsoredRailPending }))
const claimSponsorContext = vi.fn()
vi.mock("../src/features/onboarding/accountSetup", () => ({ claimSponsorContext }))
let wallet: { node: object } | undefined = { node: {} }
const account = {}
const contractService = {}
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useAztecContext: () => ({ obsidionWallet: wallet }),
  useAccountContext: () => ({ obsidionAccount: account }),
  useContractServiceContext: () => ({ contractService }),
}))

const registrationRail = await vi.importActual<
  typeof import("../src/features/onboarding/registrationRail")
>("../src/features/onboarding/registrationRail")

const { NameGate } = await import("../src/App")

/**
 * Sponsored rails bill through ClaimFPC. The open rail admits an account the L1 registry
 * registered, and the registry's proof is a name plus the L1->L2 message it emits. A nameless
 * account never gets one, and a just-registered account gets one a few L1 blocks later, so the
 * attempt is stopped here with the reason rather than at the fee.
 */
describe("name gate on the sponsored routes", () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    wallet = { node: {} }
    window.sessionStorage.removeItem("webwallet.demo")
    resetDemoFlagForTests()
    loadWalletIdentity.mockReset()
    claimSponsorContext.mockReset()
    useSponsoredRailPending.mockReset()
    useSponsoredRailPending.mockReturnValue(false)
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    vi.useRealTimers()
    window.sessionStorage.removeItem("webwallet.demo")
    resetDemoFlagForTests()
  })

  const mount = () =>
    act(() => {
      root.render(
        <MemoryRouter initialEntries={["/send"]}>
          <Routes>
            <Route element={<NameGate />}>
              <Route path="send" element={<div>send screen</div>} />
            </Route>
          </Routes>
        </MemoryRouter>,
      )
    })

  it("opens demo routes without a live PXE wallet or registration check", () => {
    window.sessionStorage.setItem("webwallet.demo", "recovery")
    resetDemoFlagForTests()
    expect(isDemoMode()).toBe(true)
    wallet = undefined
    loadWalletIdentity.mockReturnValue({ address: "0xabc", handle: "taga" })
    useSponsoredRailPending.mockImplementation(registrationRail.useSponsoredRailPending)

    mount()

    expect(host.textContent).toContain("send screen")
    expect(host.querySelector('[data-testid="registration-pending"]')).toBeNull()
    expect(claimSponsorContext).not.toHaveBeenCalled()
  })

  it("blocks the attempt, and says why, when the account has no name", () => {
    loadWalletIdentity.mockReturnValue({ address: "0xabc" })
    mount()
    expect(host.querySelector('[data-testid="name-required"]')).toBeTruthy()
    expect(host.textContent).toContain("Register a name first")
    expect(host.textContent).not.toContain("send screen")
  })

  it("lets a named account through", () => {
    loadWalletIdentity.mockReturnValue({ address: "0xabc", handle: "taga" })
    mount()
    expect(host.textContent).toContain("send screen")
    expect(host.querySelector('[data-testid="name-required"]')).toBeNull()
  })

  it("does not block before an identity exists — WalletGate owns that case", () => {
    loadWalletIdentity.mockReturnValue(null)
    mount()
    expect(host.textContent).toContain("send screen")
  })

  it("holds a named account while its registration message is still in flight", () => {
    loadWalletIdentity.mockReturnValue({ address: "0xabc", handle: "taga" })
    useSponsoredRailPending.mockReturnValue(true)
    mount()
    expect(host.querySelector('[data-testid="registration-pending"]')).toBeTruthy()
    expect(host.textContent).toContain("Finishing your registration")
    expect(host.textContent).not.toContain("send screen")
  })

  it("opens the flow once the message lands", () => {
    loadWalletIdentity.mockReturnValue({ address: "0xabc", handle: "taga" })
    useSponsoredRailPending.mockReturnValue(false)
    mount()
    expect(host.textContent).toContain("send screen")
    expect(host.querySelector('[data-testid="registration-pending"]')).toBeNull()
  })

  it("never mounts the deposit introduction while checking registration or waiting for its sweep", async () => {
    vi.useFakeTimers()
    loadWalletIdentity.mockReturnValue({ address: "0xabc", handle: "taga" })
    useSponsoredRailPending.mockImplementation(registrationRail.useSponsoredRailPending)
    let rejectCheck!: (reason: unknown) => void
    claimSponsorContext.mockReturnValueOnce(new Promise((_, reject) => {
      rejectCheck = reject
    }))
    const depositMounted = vi.fn()
    function DepositIntroduction() {
      depositMounted()
      return <div>Deposits private by default</div>
    }
    act(() => {
      root.render(
        <MemoryRouter initialEntries={["/deposit"]}>
          <Routes>
            <Route element={<NameGate />}>
              <Route path="deposit" element={<DepositIntroduction />} />
            </Route>
          </Routes>
        </MemoryRouter>,
      )
    })
    expect(depositMounted).not.toHaveBeenCalled()
    expect(host.textContent).toContain("Finishing your registration")

    await act(async () => {
      rejectCheck(new registrationRail.RegistrationPendingError({ pending: "message" }))
    })
    expect(depositMounted).not.toHaveBeenCalled()
    expect(host.textContent).toContain("Finishing your registration")

    claimSponsorContext.mockResolvedValueOnce({})
    await act(async () => {
      await vi.advanceTimersByTimeAsync(12_000)
    })
    expect(depositMounted).toHaveBeenCalled()
    expect(host.textContent).toContain("Deposits private by default")
  })

  it("opens a registered account's flow after the initial check succeeds", async () => {
    loadWalletIdentity.mockReturnValue({ address: "0xabc", handle: "taga" })
    useSponsoredRailPending.mockImplementation(registrationRail.useSponsoredRailPending)
    let resolveCheck!: (value: unknown) => void
    claimSponsorContext.mockReturnValueOnce(new Promise((resolve) => {
      resolveCheck = resolve
    }))
    mount()
    expect(host.textContent).not.toContain("send screen")
    await act(async () => {
      resolveCheck({})
    })
    expect(host.textContent).toContain("send screen")
  })
})
