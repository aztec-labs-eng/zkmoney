import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter, Outlet, Route, Routes, useNavigate, useOutletContext } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { resetDemoFlagForTests } from "../src/dev/demoFlag"

const loadWalletIdentity = vi.fn()
vi.mock("../src/features/identity/walletIdentity", () => ({ loadWalletIdentity }))
const useSponsoredRailPending = vi.fn()
vi.mock("../src/features/onboarding/sponsoredRailReadiness", () => ({ useSponsoredRailPending }))
const claimSponsorContext = vi.fn()
vi.mock("../src/features/onboarding/claimSponsorship", () => ({ claimSponsorContext }))
let wallet: { node: object } | null
let account: object | null
let contractService: object | null
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useAztecContext: () => ({ obsidionWallet: wallet }),
  useAccountContext: () => ({ obsidionAccount: account }),
  useContractServiceContext: () => ({ contractService }),
}))

const registrationRail = await vi.importActual<
  typeof import("../src/features/onboarding/registrationRail")
>("../src/features/onboarding/registrationRail")
const sponsoredRailReadiness = await vi.importActual<
  typeof import("../src/features/onboarding/sponsoredRailReadiness")
>("../src/features/onboarding/sponsoredRailReadiness")

vi.mock("../src/features/payments/PaymentsScreen", () => ({
  PaymentsScreen: () => {
    const navigate = useNavigate()
    return (
      <div data-testid="payments-page">
        <button onClick={() => navigate("/links/new")}>Open paylink</button>
      </div>
    )
  },
}))

vi.mock("../src/features/withdraw/WithdrawMethodScreen", () => ({
  WithdrawMethodScreen: ({ railReady }: { railReady: boolean }) => {
    const navigate = useNavigate()
    return (
      <div data-testid="withdraw-picker">
        <button onClick={() => navigate("/withdraw/fresh")}>Open withdrawal</button>
        <Outlet context={{ railReady }} />
      </div>
    )
  },
}))

const { NameGate, SponsoredRailGate, PaymentsRoute, WithdrawalRoute } = await import("../src/App")
const { setRegistrationMigrationNeeded, useMigrationDialogRequest } = await import(
  "../src/features/migration/migrationDialog"
)

/**
 * Two gates front the wallet's flows. NameGate sends a nameless account to register one. Behind
 * it, SponsoredRailGate holds the flows whose only rail is ClaimFPC-sponsored: the open rail admits
 * an account the L1 registry registered, and the registry's proof is a name plus the L1->L2 message
 * it emits, which a just-registered account gets a few L1 blocks later. Each stops the attempt
 * with the reason rather than at the fee. Deposit sits behind the first gate only: its address
 * derives from the account, and the broadcast behind it waits for the rail in the background.
 */
describe("gates on the wallet's flows", () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    wallet = { node: {} }
    account = {}
    contractService = {}
    window.history.replaceState({}, "", "/")
    sessionStorage.removeItem("webwallet.demo")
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
    window.history.replaceState({}, "", "/")
    sessionStorage.removeItem("webwallet.demo")
    resetDemoFlagForTests()
  })

  const mount = (path = "send", Gate: typeof NameGate = SponsoredRailGate) =>
    act(() => {
      root.render(
        <MemoryRouter initialEntries={[`/${path}`]}>
          <Routes>
            <Route element={<Gate />}>
              <Route path={path} element={<div>{path} screen</div>} />
            </Route>
          </Routes>
        </MemoryRouter>,
      )
    })

  describe("name gate", () => {
    it("blocks the attempt, and says why, when the account has no name", () => {
      loadWalletIdentity.mockReturnValue({ address: "0xabc" })
      mount("deposit", NameGate)
      expect(host.querySelector('[data-testid="name-required"]')).toBeTruthy()
      expect(host.textContent).toContain("Register a name first")
      expect(host.textContent).not.toContain("deposit screen")
    })

    it("lets a named account through", () => {
      loadWalletIdentity.mockReturnValue({ address: "0xabc", handle: "taga" })
      mount("deposit", NameGate)
      expect(host.textContent).toContain("deposit screen")
      expect(host.querySelector('[data-testid="name-required"]')).toBeNull()
    })

    it("does not block before an identity exists — WalletGate owns that case", () => {
      loadWalletIdentity.mockReturnValue(null)
      mount("deposit", NameGate)
      expect(host.textContent).toContain("deposit screen")
    })

    it("opens the deposit screen while the registration message is still in flight", () => {
      // The address needs no rail; its broadcast waits in the background.
      loadWalletIdentity.mockReturnValue({ address: "0xabc", handle: "taga" })
      useSponsoredRailPending.mockReturnValue(true)
      mount("deposit", NameGate)
      expect(host.textContent).toContain("deposit screen")
      expect(host.querySelector('[data-testid="registration-pending"]')).toBeNull()
    })
  })

  describe("paylink entry over Payments", () => {
    function PaylinkEntry() {
      const { railReady } = useOutletContext<{ railReady: boolean }>()
      const navigate = useNavigate()
      return (
        <div data-testid="paylink-entry">
          <button disabled={!railReady}>Create paylink</button>
          <button onClick={() => navigate("/payments")}>Close</button>
        </div>
      )
    }
    const payments = (path = "/payments") =>
      act(() =>
        root.render(
          <MemoryRouter initialEntries={[path]}>
            <Routes>
              <Route element={<PaymentsRoute />}>
                <Route path="payments" element={null} />
                <Route path="links/new" element={<PaylinkEntry />} />
              </Route>
            </Routes>
          </MemoryRouter>,
        ),
      )

    it("checks before the click and keeps the page and form mounted through the answer and close", async () => {
      loadWalletIdentity.mockReturnValue({ address: "0xabc", handle: "taga" })
      useSponsoredRailPending.mockImplementation(sponsoredRailReadiness.useSponsoredRailPending)
      let resolveCheck!: (value: unknown) => void
      claimSponsorContext.mockReturnValue(
        new Promise((resolve) => {
          resolveCheck = resolve
        }),
      )
      payments()
      const page = host.querySelector('[data-testid="payments-page"]')!
      expect(claimSponsorContext).toHaveBeenCalledOnce()
      act(() => host.querySelector<HTMLButtonElement>("button")!.click())
      const entry = host.querySelector('[data-testid="paylink-entry"]')!
      expect(entry).not.toBeNull()
      expect(page.isConnected).toBe(true)
      expect(entry.querySelector("button")!.disabled).toBe(true)
      expect(host.textContent).not.toContain("Loading zk.money")
      expect(claimSponsorContext).toHaveBeenCalledOnce()
      await act(async () => resolveCheck({}))
      expect(page.isConnected).toBe(true)
      expect(entry.isConnected).toBe(true)
      expect(entry.querySelector("button")!.disabled).toBe(false)
      act(() => entry.querySelectorAll<HTMLButtonElement>("button")[1].click())
      expect(page.isConnected).toBe(true)
      expect(entry.isConnected).toBe(false)
    })

    it("opens a direct paylink entry during checking with creation disabled", () => {
      loadWalletIdentity.mockReturnValue({ address: "0xabc", handle: "taga" })
      useSponsoredRailPending.mockReturnValue(undefined)
      payments("/links/new")
      expect(host.querySelector('[data-testid="payments-page"]')).not.toBeNull()
      expect(host.querySelector('[data-testid="paylink-entry"] button:disabled')).not.toBeNull()
      expect(host.textContent).not.toContain("Loading zk.money")
    })

    it.each([true, "nameless"])("still blocks an unavailable sponsored rail (%s)", (state) => {
      loadWalletIdentity.mockReturnValue({
        address: "0xabc",
        handle: state === "nameless" ? undefined : "taga",
      })
      useSponsoredRailPending.mockReturnValue(state === true)
      payments("/links/new")
      expect(host.querySelector('[data-testid="paylink-entry"]')).toBeNull()
      expect(host.textContent).toContain(
        state === true ? "Finishing your registration" : "Register a name first",
      )
    })
  })

  describe("sponsored rail gate", () => {
    it("holds a named account while its registration message is still in flight", () => {
      loadWalletIdentity.mockReturnValue({ address: "0xabc", handle: "taga" })
      useSponsoredRailPending.mockReturnValue(true)
      mount()
      expect(host.querySelector('[data-testid="registration-pending"]')).toBeTruthy()
      expect(host.textContent).toContain("Finishing your registration")
      expect(host.textContent).not.toContain("send screen")
    })

    it("offers the upgrade when the account must upgrade to register here", () => {
      loadWalletIdentity.mockReturnValue({ address: "0xabc", handle: "taga" })
      useSponsoredRailPending.mockReturnValue(true)
      setRegistrationMigrationNeeded(true)
      let requests = 0
      function Requests() {
        requests = useMigrationDialogRequest()
        return null
      }
      try {
        act(() => {
          root.render(
            <MemoryRouter initialEntries={["/send"]}>
              <Routes>
                <Route element={<SponsoredRailGate />}>
                  <Route path="send" element={<div>send screen</div>} />
                </Route>
              </Routes>
              <Requests />
            </MemoryRouter>,
          )
        })
        expect(host.querySelector('[data-testid="registration-update"]')).toBeTruthy()
        expect(host.textContent).not.toContain("Finishing your registration")
        const before = requests
        const update = [...host.querySelectorAll("button")].find(
          (b) => b.textContent === "Upgrade now",
        )!
        act(() => update.click())
        expect(requests).toBe(before + 1)
      } finally {
        act(() => setRegistrationMigrationNeeded(false))
      }
    })

    it("shows a generic loading screen while the registration check has not answered", () => {
      loadWalletIdentity.mockReturnValue({ address: "0xabc", handle: "taga" })
      useSponsoredRailPending.mockReturnValue(undefined)
      mount()
      expect(host.textContent).toContain("Loading zk.money")
      expect(host.textContent).not.toContain("Finishing your registration")
      expect(host.textContent).not.toContain("send screen")
    })

    it("opens the flow once the message lands", () => {
      loadWalletIdentity.mockReturnValue({ address: "0xabc", handle: "taga" })
      useSponsoredRailPending.mockReturnValue(false)
      mount()
      expect(host.textContent).toContain("send screen")
      expect(host.querySelector('[data-testid="registration-pending"]')).toBeNull()
    })

    it("never mounts a sponsored flow while checking registration or waiting for its sweep", async () => {
      vi.useFakeTimers()
      loadWalletIdentity.mockReturnValue({ address: "0xabc", handle: "taga" })
      useSponsoredRailPending.mockImplementation(sponsoredRailReadiness.useSponsoredRailPending)
      let rejectCheck!: (reason: unknown) => void
      claimSponsorContext.mockReturnValueOnce(
        new Promise((_, reject) => {
          rejectCheck = reject
        }),
      )
      const withdrawMounted = vi.fn()
      function WithdrawIntroduction() {
        withdrawMounted()
        return <div>Withdraw to L1</div>
      }
      act(() => {
        root.render(
          <MemoryRouter initialEntries={["/withdraw"]}>
            <Routes>
              <Route element={<SponsoredRailGate />}>
                <Route path="withdraw" element={<WithdrawIntroduction />} />
              </Route>
            </Routes>
          </MemoryRouter>,
        )
      })
      expect(withdrawMounted).not.toHaveBeenCalled()
      expect(host.textContent).toContain("Loading zk.money")
      expect(host.textContent).not.toContain("Finishing your registration")

      await act(async () => {
        rejectCheck(new registrationRail.RegistrationPendingError({ pending: "message" }))
      })
      expect(withdrawMounted).not.toHaveBeenCalled()
      expect(host.textContent).toContain("Finishing your registration")

      claimSponsorContext.mockResolvedValueOnce({})
      await act(async () => {
        await vi.advanceTimersByTimeAsync(12_000)
      })
      expect(withdrawMounted).toHaveBeenCalled()
      expect(host.textContent).toContain("Withdraw to L1")
    })

    it("opens a registered account's flow after the initial check succeeds", async () => {
      loadWalletIdentity.mockReturnValue({ address: "0xabc", handle: "taga" })
      useSponsoredRailPending.mockImplementation(sponsoredRailReadiness.useSponsoredRailPending)
      let resolveCheck!: (value: unknown) => void
      claimSponsorContext.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveCheck = resolve
        }),
      )
      mount()
      expect(host.textContent).not.toContain("send screen")
      await act(async () => {
        resolveCheck({})
      })
      expect(host.textContent).toContain("send screen")
    })

    it.each(["send", "withdraw"])("opens the demo %s route without wallet services", (path) => {
      window.history.replaceState({}, "", "/?demo=activity")
      wallet = account = contractService = null
      loadWalletIdentity.mockReturnValue({ address: "0xabc", handle: "demo" })
      useSponsoredRailPending.mockImplementation(sponsoredRailReadiness.useSponsoredRailPending)
      mount(path)
      expect(host.textContent).toContain(`${path} screen`)
      expect(host.querySelector('[data-testid="registration-pending"]')).toBeNull()
      expect(claimSponsorContext).not.toHaveBeenCalled()
    })

    it("holds a real wallet's sponsored route behind the loading screen until wallet services are available", () => {
      wallet = account = contractService = null
      loadWalletIdentity.mockReturnValue({ address: "0xabc", handle: "taga" })
      useSponsoredRailPending.mockImplementation(sponsoredRailReadiness.useSponsoredRailPending)
      mount("withdraw")
      expect(host.textContent).toContain("Loading zk.money")
      expect(host.textContent).not.toContain("Finishing your registration")
      expect(host.textContent).not.toContain("withdraw screen")
      expect(claimSponsorContext).not.toHaveBeenCalled()
    })
  })

  describe("withdrawal entry", () => {
    function Entry() {
      const { railReady } = useOutletContext<{ railReady: boolean }>()
      return <button data-testid="withdraw-confirm" disabled={!railReady}>Confirm withdrawal</button>
    }
    const withdraw = (path = "/withdraw") => act(() => {
      root.render(
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="withdraw" element={<WithdrawalRoute />}>
              <Route index element={null} />
              <Route path="fresh" element={<Entry />} />
            </Route>
          </Routes>
        </MemoryRouter>,
      )
    })

    it("opens the picker immediately and preserves the sheet while eligibility resolves", async () => {
      loadWalletIdentity.mockReturnValue({ address: "0xabc", handle: "taga" })
      useSponsoredRailPending.mockImplementation(sponsoredRailReadiness.useSponsoredRailPending)
      let resolve!: (value: unknown) => void
      claimSponsorContext.mockReturnValue(new Promise((done) => { resolve = done }))
      withdraw()
      const picker = host.querySelector('[data-testid="withdraw-picker"]')!
      expect(picker).not.toBeNull()
      expect(host.textContent).not.toContain("Loading zk.money")
      act(() => picker.querySelector<HTMLButtonElement>("button")!.click())
      const confirm = host.querySelector<HTMLButtonElement>('[data-testid="withdraw-confirm"]')!
      expect(confirm.disabled).toBe(true)
      expect(picker.isConnected).toBe(true)
      await act(async () => resolve({}))
      expect(picker.isConnected).toBe(true)
      expect(confirm.isConnected).toBe(true)
      expect(confirm.disabled).toBe(false)
      expect(claimSponsorContext).toHaveBeenCalledOnce()
    })

    it("opens a direct sheet while checking and prevents confirmation", () => {
      loadWalletIdentity.mockReturnValue({ address: "0xabc", handle: "taga" })
      useSponsoredRailPending.mockReturnValue(undefined)
      withdraw("/withdraw/fresh")
      expect(host.querySelector('[data-testid="withdraw-picker"]')).not.toBeNull()
      expect(host.querySelector<HTMLButtonElement>('[data-testid="withdraw-confirm"]')!.disabled).toBe(true)
      expect(host.textContent).not.toContain("Loading zk.money")
    })

    it("lets a pending account view methods before attempting a withdrawal", () => {
      loadWalletIdentity.mockReturnValue({ address: "0xabc", handle: "taga" })
      useSponsoredRailPending.mockReturnValue(true)
      withdraw()
      expect(host.querySelector('[data-testid="withdraw-picker"]')).not.toBeNull()
      act(() => host.querySelector<HTMLButtonElement>("button")!.click())
      expect(host.querySelector('[data-testid="withdraw-confirm"]')).toBeNull()
      expect(host.textContent).toContain("Finishing your registration")
    })
  })
})
