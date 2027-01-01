/** Guards: no address while the claim is unsettled; no early spot; the right QR. */
import { act } from "react"
import type { Root } from "react-dom/client"
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom"
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  type PendingRegistrationRecord,
  type RegistrationTerms,
  derived,
  passThroughScreener,
} from "@obsidion/front-core"
import { ScreeningProvider } from "@obsidion/front-core/react"
import type { Hex } from "viem"
import { testScreenings, closeTestSession, pageRoot } from "../../support/page"
import { TX_AMOUNT_CAP } from "../../../../sdk/test/utils/constants"

const ACCOUNT = "0x00000000000000000000000000000000000000aa"
const L2_ADDRESS = `0x${"cd".repeat(32)}` as Hex

/** The account holds no address (the open's read finds none), and the coin row derives. */
const resolveDefault = async (...args: unknown[]): Promise<DepositAddress | undefined> =>
  (args[1] as { derive?: boolean } | undefined)?.derive === false
    ? undefined
    : { address: "0xdeadbeef", name: "alice.oxide.eth" }
const depositAddress =
  vi.fn<(...args: unknown[]) => Promise<DepositAddress | undefined>>(resolveDefault)
const MANIFEST_TOKEN = vi.hoisted(() => "0x00000000000000000000000000000000000000bb" as Hex)

// Stable identities so `resolveAddress` keeps one identity across renders.
const aztec = { obsidionWallet: { networkId: "0xnet" } }

const navigate = vi.hoisted(() => vi.fn())
// What the rail observes at the address.
const held = vi.hoisted(() => vi.fn(async (): Promise<bigint> => 0n))
// Plenty of shared capacity, read from a fake bucket instead of the network.
const capacity = vi.hoisted(() => ({ availableAtomic: 40_000n * 10n ** 18n }))
const capacityFake = (await import("../../support/fakeCapacity")).fakeCapacityStore(capacity)
vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => navigate,
}))
// One instance, like the session's: the screen keys effects off its identity.
const gateway = { depositAddress }
vi.mock("../../../../front-core/src/engine/deposits/depositTokens", async (importOriginal) => {
  const { mockLoadDepositFacts, singleToken } = await import("../../support/depositTokens")
  const own = singleToken(MANIFEST_TOKEN, "TEST")
  return mockLoadDepositFacts(
    importOriginal,
    () => own,
    async () => ({
      fee: "0.25",
      token: MANIFEST_TOKEN,
      sweepFeeAtomic: 250_000_000_000_000_000n,
      txAmountCap: TX_AMOUNT_CAP,
    }),
  )
})

const { DepositScreen } = await import("../../../src/ui/deposit/DepositScreen/DepositScreen")
const { default: pausedCopy } = await import(
  "@obsidion/wallet-features/registration/registrationPaused.copy"
)
const { backToMethod, openDepositSheet } = await import("../../support/depositFlow")
const { setIdentity } = await import("../../support/identity")
const { seedRegistration } = await import("../../support/registrationFixtures")
const { defaultConfig, openedTestSession } = await import("../../support/page")
const { DepositRoute } = await import("../../../src/ui/deposit/DepositRoute/DepositRoute")
const { asksAddMoney, useOpenDeposit } = await import("../../../src/ui/registration/useOpenDeposit")
const { checkUpgradeLock } = await import("@obsidion/wallet-features/flows/migration/upgradeLock")
const { platformStorage } = await import("../../../src/platform/storage/platformStorage")
const lockPage = { config: defaultConfig, platform: { storage: platformStorage } }
const { provideFakeDepositRail } = await import("../../support/fakeDepositRail")
const { default: walletModalCopy } = await import(
  "@obsidion/wallet-features/deposit/DepositFromWalletModal/DepositFromWalletModal.copy"
)
const { default: depositCopy } = await import(
  "@obsidion/wallet-features/deposit/DepositScreen/DepositScreen.copy"
)
import { PAID_ASK, RANDOM, usd } from "../../support/registrationPrices"
import type { DepositAddress } from "@obsidion/wallet-features/sipa/depositTarget"

/**
 * The deposit gates are effectful, not cosmetic: no address may be derived or published while the
 * tag is unconfirmed. A settled tag reads the held address on open and derives one on the coin row, which
 * opens the address sheet.
 */
const { openTestSession } = await import("../../support/session")
const { writeDeviceKeys } = await import("../../../src/platform/storage/deviceKeys")
const { testPage } = await import("../../support/page")
const deviceDb = testPage().database
const { testAnalytics } = await import("../../support/analytics")
// Both streams into one record, as the screen sends them.
const fireEvent = vi.fn()
const sends = [
  vi.spyOn(testAnalytics(), "fireEvent").mockImplementation(fireEvent),
  vi.spyOn(testAnalytics(), "fireOnboardingEvent").mockImplementation(fireEvent),
]
afterAll(() => sends.forEach((send) => send.mockRestore()))
const { fakeL1Wallet, withL1Wallet } = await import("../../support/fakeL1Wallet")
let wallet: ReturnType<typeof fakeL1Wallet>
beforeEach(async () => {
  // An account's session: a visitor's files no registration.
  await writeDeviceKeys(deviceDb, { storageId: "a1" })
  const session = openTestSession({
    capacity: capacityFake,
    wallet: aztec.obsidionWallet,
    contractService: {},
    account: { getAddress: () => "0xaztec" },
    sipaAddresses: gateway,
  })
  wallet = fakeL1Wallet()
  withL1Wallet(session, wallet.wallet)
  await session.registrations.ready
})
afterEach(closeTestSession)

/** Home, saying whether Add money opened over it. */
function Home() {
  const { state } = useLocation()
  return <i data-testid="home" data-add-money={asksAddMoney(state)} />
}

describe("DepositScreen — claiming gate", () => {
  let container: HTMLDivElement
  let root: Root

  let seeded: PendingRegistrationRecord
  /** Lays `patch` over the seeded record, as the writers would leave it. */
  const patch = (fields: Partial<PendingRegistrationRecord>) =>
    seedRegistration((seeded = { ...seeded, ...fields }))
  const saveTerms = (terms: RegistrationTerms) => patch({ terms })

  async function seedPendingClaim(
    over: { fundedAt?: number; l1ChainId?: number; broadcast?: boolean } = { fundedAt: Date.now() },
  ) {
    localStorage.clear()
    seeded = {
      account: ACCOUNT,
      tag: "alice",
      nameHash: `0x${"77".repeat(32)}` as Hex,
      l2Address: L2_ADDRESS,
      r1Key: { qx: `0x${"a1".repeat(32)}`, qy: `0x${"a2".repeat(32)}` },
      credentialId: "Y3JlZC1pZC0wMDE",
      l1ChainId: 11155111,
      sipaAddress: `0x${"5a".repeat(20)}`,
      fee: String(RANDOM.fee),
      beneficiary: ACCOUNT as Hex,
      depositToken: `0x${"bb".repeat(20)}` as Hex,
      broadcast: true,
      phase: "awaiting_deposit",
      retries: 0,
      startTime: Date.now(),
      ...over,
    }
    await seedRegistration(seeded)
    await setIdentity({ handle: "alice", address: L2_ADDRESS, claimedAt: 1, pending: true })
    return { upsert: patch }
  }

  /** The deposit modal, on the flow's first step, whose picks lead to the method step. */
  const render = () =>
    act(async () => {
      root.render(
        <MemoryRouter>
          <ScreeningProvider screenings={testScreenings(passThroughScreener)}>
            <DepositScreen over={{ onClose: vi.fn() }} />
          </ScreeningProvider>
        </MemoryRouter>,
      )
    })

  /** Home's deposit sheet, as ActivationHome hosts it. */
  const renderSheet = (onClose = vi.fn()) =>
    act(async () => {
      root.render(
        <MemoryRouter>
          <ScreeningProvider screenings={testScreenings(passThroughScreener)}>
            <DepositScreen onClose={onClose} />
          </ScreeningProvider>
        </MemoryRouter>,
      )
    })
  /** /deposit reached by URL, with Home and the pending step a route away. */
  const renderRoute = () =>
    act(async () => {
      root.render(
        <MemoryRouter initialEntries={["/deposit"]}>
          <ScreeningProvider screenings={testScreenings(passThroughScreener)}>
            <Routes>
              <Route path="/deposit" element={<DepositRoute />} />
              <Route path="/" element={<Home />} />
              <Route path="/claim/:tag" element={<i data-testid="pending-step" />} />
            </Routes>
          </ScreeningProvider>
        </MemoryRouter>,
      )
    })
  const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid='${id}']`)
  const coinRow = () =>
    container.querySelector<HTMLButtonElement>("[data-testid='deposit-coin-TEST']")
  const openCoin = async () => {
    const row = coinRow()
    if (row) await act(async () => row.click())
    else await openDepositSheet("TEST")
  }
  // The funding sheet's amount field: the sheet is a step of the deposit flow's dialog.
  const fundSheet = () => document.querySelector("[aria-label='Amount to send']")

  /** First visit opens the privacy disclaimer in front of the coin list. */
  const dismissDisclaimer = () =>
    act(async () => {
      const gotIt = [...container.querySelectorAll("button")].find(
        (b) => b.textContent === "Got it",
      )
      gotIt?.click()
    })

  let check: ReturnType<typeof provideFakeDepositRail>
  beforeEach(() => {
    vi.clearAllMocks()
    held.mockResolvedValue(0n)
    check = provideFakeDepositRail({
      addresses: () => ["0xdeadbeef", `0x${"5a".repeat(20)}`, "0xfeedbeef"],
      held,
      token: () => MANIFEST_TOKEN as Hex,
    })
    container = document.createElement("div")
    document.body.appendChild(container)
    root = pageRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("holds the connect-wallet rail while the tag is unconfirmed", async () => {
    await seedPendingClaim()
    await render()

    // The claim hold covers the connected-wallet rail too: nothing opens a picker or resolves an
    // address while the name is still landing.
    expect(container.textContent).toContain("still being claimed")
    expect(container.querySelector("[data-testid='deposit-connect-link']")).toBeNull()
    expect(depositAddress).not.toHaveBeenCalled()
  })

  it("shows the registration's own address on Home's sheet once its first broadcast landed", async () => {
    await seedPendingClaim({ l1ChainId: defaultConfig.l1ChainId, broadcast: false })
    await patch({ tagConfirmed: true })
    await renderSheet()

    const fired = fireEvent.mock.calls.map(([e]) => e)
    expect(fired.indexOf("deposit_sheet_opened")).toBeGreaterThanOrEqual(0)
    expect(fired.indexOf("deposit_sheet_opened")).toBeLessThan(
      fired.indexOf("registration_deposit_opened"),
    )
    expect(fireEvent).toHaveBeenCalledWith("deposit_sheet_opened", { registration: true })
    await vi.waitFor(() =>
      expect(byId("deposit-coin-continue")?.hasAttribute("disabled")).toBe(false),
    )
    await act(async () => byId("deposit-coin-continue")!.click())
    expect(byId("deposit-registration-ask")?.textContent).toBe(
      `Deposit at least ${usd(PAID_ASK)} to activate your account.`,
    )
    // The broadcast that posts the recovery entries has not landed: its status stands in.
    expect(byId("broadcast-status")).not.toBeNull()
    expect(document.body.innerHTML).not.toContain(seeded.sipaAddress)
    await act(async () => {
      await patch({ broadcast: true })
    })
    expect(byId("broadcast-status")).toBeNull()
    expect(document.body.innerHTML).toContain(seeded.sipaAddress)
    // The registration's address reports from its record's creation, never as a plain deposit's.
    expect(fireEvent.mock.calls.map(([e]) => e)).not.toContain("deposit_address_shown")
    expect(depositAddress).not.toHaveBeenCalled()
  })

  it("closes Home's sheet when the registration's funds land, instead of turning into a plain deposit", async () => {
    const store = await seedPendingClaim({ l1ChainId: defaultConfig.l1ChainId, broadcast: false })
    const onClose = vi.fn()
    await renderSheet(onClose)
    expect(onClose).not.toHaveBeenCalled()

    await act(async () => {
      await store.upsert({ fundedAt: Date.now() })
    })
    expect(onClose).toHaveBeenCalled()
  })

  it("sends /deposit for an owed registration that needs a check straight to its pending step", async () => {
    // A link's claim funds a ticket sign-up: only the pending step runs it.
    await seedPendingClaim({ l1ChainId: defaultConfig.l1ChainId })
    await saveTerms({ deadline: 0, paylinkFunded: true, paylinkId: "link-1" })
    await renderRoute()

    await vi.waitFor(() => expect(byId("pending-step")).not.toBeNull())
    expect(byId("deposit-claiming")).toBeNull()
    expect(openedTestSession()!.page.depositSheet.get()).toBe(false)
    expect(depositAddress).not.toHaveBeenCalled()
  })

  it.each([
    [
      "a live quote",
      () =>
        saveTerms({ deadline: Math.floor(Date.now() / 1000) + 3600, fee: "1", minDeposit: "2" }),
    ],
    ["a lapsed quote", () => saveTerms({ deadline: 1 })],
  ])("sends /deposit for an owed registration at %s to Home's deposit sheet", async (_, terms) => {
    await seedPendingClaim({ l1ChainId: defaultConfig.l1ChainId })
    await terms()
    await renderRoute()

    await vi.waitFor(() => expect(byId("home")).not.toBeNull())
    expect(openedTestSession()!.page.depositSheet.get()).toBe(true)
    expect(byId("deposit-claiming")).toBeNull()
    expect(depositAddress).not.toHaveBeenCalled()
  })

  it("sends /deposit with nothing owed to Home with Add money over it", async () => {
    localStorage.clear()
    await setIdentity({ handle: "alice", address: L2_ADDRESS, claimedAt: 1 })
    await renderRoute()

    await vi.waitFor(() => expect(byId("home")).not.toBeNull())
    expect(byId("home")!.dataset.addMoney).toBe("true")
    expect(openedTestSession()!.page.depositSheet.get()).toBe(false)
  })

  function Opener() {
    const open = useOpenDeposit()
    return <button type="button" data-testid="open-deposit" onClick={() => open()} />
  }
  const renderOpener = () =>
    act(async () =>
      root.render(
        <MemoryRouter>
          <Opener />
        </MemoryRouter>,
      ),
    )

  it("sends a deposit to the gated deposit page while the account's upgrade lock is unread", async () => {
    await seedPendingClaim({ l1ChainId: defaultConfig.l1ChainId })
    await renderOpener()
    navigate.mockClear()
    await act(async () => byId("open-deposit")!.click())
    expect(navigate).toHaveBeenCalledWith("/deposit", { replace: false, state: undefined })
    expect(openedTestSession()!.page.depositSheet.get()).toBe(false)
  })

  it.each([
    ["needs no check", {}, "/"],
    ["needs a check", { deadline: 0, paylinkFunded: true, paylinkId: "link-1" }, "/claim/alice"],
  ] as const)("opens the deposit where an owed registration that %s leads", async (_, over, to) => {
    await seedPendingClaim({ l1ChainId: defaultConfig.l1ChainId })
    if ("paylinkFunded" in over) await saveTerms(over)
    await checkUpgradeLock(lockPage, L2_ADDRESS)
    await renderOpener()
    await vi.waitFor(async () => {
      navigate.mockClear()
      await act(async () => byId("open-deposit")!.click())
      expect(navigate).toHaveBeenCalledWith(to, { replace: false, state: undefined })
    })
    expect(openedTestSession()!.page.depositSheet.get()).toBe(to === "/")
  })

  it("shows paused registrations on Home's sheet instead of sending them to the pending step", async () => {
    await seedPendingClaim({ l1ChainId: defaultConfig.l1ChainId })
    // A claim signed without a schedule leaves the price to the deployment, which prices none.
    await saveTerms({ deadline: Math.floor(Date.now() / 1000) + 3600 })
    const session = openedTestSession()!
    const facts = session.registrationAsk
    Object.defineProperty(session, "registrationAsk", {
      configurable: true,
      value: derived([facts], (f) => f && { ...f, chainSchedule: null }),
    })
    await renderSheet()

    const paused = () => byId("deposit-paused-status")
    await vi.waitFor(() => expect(paused()?.textContent).toContain(pausedCopy.notice))
    expect(paused()?.textContent).toContain(pausedCopy.title)
    expect(byId("deposit-claiming")).toBeNull()
    expect(byId("deposit-coin-continue")).toBeNull()
    expect(byId("deposit-address")).toBeNull()
    expect(document.querySelector("[aria-label='Deposit address QR code']")).toBeNull()
    expect(navigate).not.toHaveBeenCalledWith("/claim/alice")
    expect(depositAddress).not.toHaveBeenCalled()
  })

  it("holds Home's sheet while a transfer an earlier build saved may still land, and asks once it is gone", async () => {
    await seedPendingClaim({ l1ChainId: defaultConfig.l1ChainId, broadcast: false })
    // That build's pay block saved its transfer's hash and dropped its send hold before the receipt.
    const txHash = ("0x" + "7e".repeat(32)) as Hex
    await patch({
      tagConfirmed: true,
      submittedFunding: { txHash, at: Date.now(), from: ACCOUNT as Hex, nonce: 3 },
    })
    await renderSheet()

    const pending = () => byId("deposit-transfer-pending")
    await vi.waitFor(() =>
      expect(pending()?.textContent).toContain(walletModalCopy.stages.confirming),
    )
    expect(pending()?.textContent).toContain(depositCopy.hold.paused)
    expect(byId("deposit-coin-continue")).toBeNull()
    expect(byId("deposit-address")).toBeNull()

    // The chain shows the transfer never lands: the saved hash goes, as a failed submission leaves it.
    await act(async () => {
      await patch({ submittedFunding: undefined })
    })
    expect(pending()).toBeNull()
    await vi.waitFor(() =>
      expect(byId("deposit-coin-continue")?.hasAttribute("disabled")).toBe(false),
    )
  })

  it("encodes an EIP-681 transfer URI so a wallet scan pre-fills send", async () => {
    localStorage.clear()
    await setIdentity({ handle: "alice", address: L2_ADDRESS, claimedAt: 1 })
    await render()
    await dismissDisclaimer()

    await openCoin()

    // Desktop layout: the code sits in the sheet.
    const qr = container.querySelector("[aria-label='Deposit address QR code']")
    expect(qr?.innerHTML).toContain(
      `ethereum:${MANIFEST_TOKEN}@${defaultConfig.l1ChainId}/transfer?address=0xdeadbeef`,
    )
  })

  it("keeps a registration address short of its floor waiting instead of spotting it", async () => {
    await seedPendingClaim({ l1ChainId: defaultConfig.l1ChainId })
    // The earned schedule's minimum is above the 0.1 cut, so its floor is the fee plus the minimum.
    const floor = RANDOM.fee + RANDOM.min
    await saveTerms({
      deadline: 0,
      fee: String(RANDOM.fee),
      minDeposit: String(RANDOM.min),
      feeWaived: true,
    })
    vi.useFakeTimers()
    try {
      await patch({ tagConfirmed: true })
      await renderSheet()
      await vi.waitFor(() =>
        expect(byId("deposit-coin-continue")?.hasAttribute("disabled")).toBe(false),
      )
      await act(async () => byId("deposit-coin-continue")!.click())
      held.mockResolvedValue(floor - 1n)
      await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)))
      expect(check).toHaveBeenCalled()
      expect(container.textContent).not.toContain("spotted")
      expect(fireEvent).not.toHaveBeenCalledWith("deposit_funded", expect.anything())
      // At the floor the sweep accepts it, so the screen spots it.
      held.mockResolvedValue(floor)
      await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)))
      expect(fireEvent).toHaveBeenCalledWith("deposit_funded", {
        funding: "external",
        asset: "main",
        amount_bucket: expect.anything(),
        registration: true,
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it("carries one connect click through to the funding sheet when the wallet lands", async () => {
    localStorage.clear()
    await setIdentity({ handle: "alice", address: L2_ADDRESS, claimedAt: 1 })
    // A held address gives the sheet an address to fund without a derivation.
    depositAddress.mockResolvedValueOnce({ address: "0xp001ed", name: "alice.oxide.eth" })
    await render()
    await openCoin()

    const connect = await backToMethod()
    await act(async () => connect!.click())

    // The wallet picker is open and there is still nothing to fund from.
    await act(async () => wallet.set({ connecting: true }))
    expect(fundSheet()).toBeNull()

    // The account arrives a render later; the held intent opens the sheet with no second click.
    await act(async () => wallet.connect(ACCOUNT))
    expect(fundSheet()).not.toBeNull()
  })
})
