import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  PendingRegistrationStore,
  SIPADepositStore,
  formatDateLabel,
  formatTimeLabel,
  type PendingRegistrationRecord,
  WithdrawalStorage,
} from "@obsidion/front-core"
import { formatUnits, type Hex } from "viem"

const h = vi.hoisted(() => ({
  navigate: vi.fn(),
  config: { network: "testnet", l1Chain: { name: "Sepolia" }, rpId: "localhost" },
  amounts: { min: 0n, fee: 0n },
  /** How many times the controller's schedule was actually read. */
  scheduleReads: 0,
  detailPay: undefined as { total: bigint } | undefined,
  /** What the fake token answers for balanceOf(sipa). */
  balance: 0n,
  /** Portal deductions the banner nets its opening balance against; undefined while unread. */
  deductions: undefined as { fpcCut: bigint } | undefined,
  /** The relayer's sweep fee; undefined while unread. */
  sweepFee: undefined as bigint | undefined,
}))

vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => h.navigate,
}))
vi.mock("../src/config/env", () => ({
  getConfig: () => h.config,
}))
// Fake fragments never decode; the binding only needs a stable name for one.
vi.mock("../src/features/paylink/linkIdentity", () => ({
  linkIdentity: (fragment: string) => `id:${fragment}`,
}))
vi.mock("../src/config/oxideTuple", () => ({
  getOxideTuple: async () => ({ registry: "0x00000000000000000000000000000000000000e4" }),
  requireTupleField: (tuple: Record<string, string>, key: string) => tuple[key],
  l1PublicClient: () => ({
    readContract: async ({ functionName }: { functionName: string }) =>
      functionName === "REGISTRATION_MIN"
        ? (h.scheduleReads++, h.amounts.min)
        : functionName === "REGISTRATION_FEE"
        ? h.amounts.fee
        : h.balance,
  }),
}))
vi.mock("@obsidion/web-ds", () => ({
  ActivityListRow: ({ amount, onClick }: { amount?: string; onClick: () => void }) => (
    <button onClick={onClick}>
      <span data-testid="registration-row-amount">{amount}</span>
    </button>
  ),
  Card: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  Icon: () => null,
  Spinner: () => null,
  PrimaryGradientButton: ({ title, onClick }: { title: string; onClick?: () => void }) => (
    <button onClick={onClick}>{title}</button>
  ),
}))

vi.mock("../src/features/onboarding/registrationTerms", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/features/onboarding/registrationTerms")>()),
  useSweepDeductions: () => h.deductions,
  useDepositSkim: () => h.sweepFee,
}))
vi.mock("../src/features/onboarding/registrationFunding", () => ({
  useFundingTransfer: () => undefined,
}))
vi.mock("../src/features/onboarding/RegistrationDepositDetailModal", () => ({
  RegistrationDepositDetailModal: ({ pay }: { pay?: { total: bigint } }) => {
    h.detailPay = pay
    return <div data-testid="deposit-detail" />
  },
}))
const { useRegistrationDepositEntry } = await import(
  "../src/features/onboarding/useRegistrationDepositEntry"
)
function DepositFeed() {
  const entry = useRegistrationDepositEntry()
  return (
    <>
      {entry?.node}
      {entry?.modal}
    </>
  )
}

const { SecureNameNoticeCard } = await import("../src/features/onboarding/SecureNameNoticeCard")
const { formatRemaining, saveRegistrationTerms } = await import(
  "../src/features/onboarding/registrationTerms"
)
const { getPendingStore } = await import("../src/features/onboarding/webRegistration")
const { saveWalletIdentity } = await import("../src/features/identity/walletIdentity")
const { recordDepositAdmission } = await import("../src/features/identity/admission")
const { webStorage } = await import("../src/platform/storage/WebStorageAdapter")
const { loadRegistrationTerms } = await import("../src/features/onboarding/registrationTerms")
const { askedTotal } = await import("../src/features/onboarding/registrationAsk")
const { DETECTING_AMOUNT } = await import("../src/features/onboarding/useRegistrationDepositEntry")
const { formatDepositAmount, formatDepositDue } = await import(
  "../src/features/onboarding/steps/DepositTermsRows"
)
const { REGISTRATIONS_PAUSED_NOTICE } = await import(
  "../src/features/onboarding/onboardingErrorCopy"
)
const { stashClaimLink, stashTicketSignup } = await import("../src/features/paylink/claimStash")

/** Figures are built from the formatters the banner prices with, never from its sentences. */
const usd = (amount: bigint) => formatDepositAmount(amount, 18)
/** A required deposit, as the banner asks for it. */
const due = (amount: bigint) => formatDepositDue(amount, 18)
const notice = (id: string) =>
  container.querySelector(`[data-testid="${id}"]`)?.textContent ?? undefined

const ACCOUNT = "0x00000000000000000000000000000000000000f1"
const L2_ADDRESS = `0x${"22".repeat(32)}` as Hex
const DAY = 86_400_000

const record = (over: Partial<PendingRegistrationRecord> = {}) => ({
  tag: "taga",
  nameHash: `0x${"11".repeat(32)}` as Hex,
  l2Address: L2_ADDRESS,
  l1ChainId: 11155111,
  sipaAddress: "0x00000000000000000000000000000000000000c3" as Hex,
  depositToken: "0x00000000000000000000000000000000000000d4" as Hex,
  broadcast: true,
  phase: "awaiting_deposit" as const,
  retries: 0,
  startTime: Date.now(),
  ...over,
})

let container: HTMLDivElement
let root: Root

const render = () =>
  act(async () => {
    root.render(
      <MemoryRouter>
        <SecureNameNoticeCard />
      </MemoryRouter>,
    )
  })
const settleReads = () => act(async () => new Promise((r) => setTimeout(r, 0)))

beforeEach(async () => {
  vi.clearAllMocks()
  vi.stubEnv("VITE_REGISTRATION_ASK_DEPOSIT_TOTAL", "")
  ;(PendingRegistrationStore as unknown as { instance: unknown }).instance = null
  ;(SIPADepositStore as unknown as { instance: unknown }).instance = null
  ;(WithdrawalStorage as unknown as { instance: unknown }).instance = null
  localStorage.clear()
  await getPendingStore().load()
  h.amounts = { min: 0n, fee: 0n }
  h.scheduleReads = 0
  h.balance = 0n
  h.deductions = { fpcCut: 25n * 10n ** 16n }
  h.sweepFee = 5n * 10n ** 17n
  h.detailPay = undefined
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllEnvs()
})

describe("SecureNameNoticeCard", () => {
  it("keeps the hero after a paylink-funded name registers, until the payment is back in the balance", async () => {
    const { getWithdrawalStore } = await import("../src/features/withdraw/withdrawGateway")
    const withdrawals = getWithdrawalStore()
    await withdrawals.load()
    const deposits = SIPADepositStore.get(webStorage)
    await deposits.load()
    const sipa = record().sipaAddress as `0x${string}`
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1 })
    await getPendingStore().upsert(ACCOUNT, {}, record({ phase: "confirmed", sweptAt: 5 }))
    await withdrawals.create({
      localId: "wdraw_exit",
      recipient: sipa,
      recipientProvenance: "saved-recipient",
      source: "paylink",
      intent: "registration",
      amount: "1.8",
      rawAmount: String(3n * 10n ** 18n),
      tokenSymbol: "DAI",
      phase: "done",
      startTime: 10,
    })
    const deposit = (phase: "pendingClaim" | "claimed" | "recovered") =>
      deposits.upsert(
        sipa,
        { phase },
        {
          recipientL2Address: L2_ADDRESS,
          messageSecret: "0x1",
          recipientHash: "0x2",
          recoveryAddress: "",
          l1ChainId: 11155111,
          amount: "1.2",
          tokenSymbol: "DAI",
          startTime: 11,
          intent: "registration",
        },
      )
    await act(async () => {
      await deposit("pendingClaim")
    })
    await render()
    const hero = container.querySelector('[data-testid="registration-return-notice"]')
    expect(hero?.textContent).toContain("Payment on its way")
    expect(hero?.textContent).toContain("@taga is registered")
    expect(hero?.getAttribute("data-return-stage")).toBe("returning")
    await act(async () => container.querySelector("button")!.click())
    expect(h.navigate).toHaveBeenCalledWith("/activity")

    await act(async () => {
      await deposit("claimed")
    })
    await render()
    expect(container.textContent).toBe("")

    // A recovery moved the funds elsewhere: nothing is on its way, and the hero says nothing.
    await act(async () => {
      await deposit("recovered")
    })
    await render()
    expect(container.textContent).toBe("")
  })

  it("renders nothing without a pending identity waiting on its deposit", async () => {
    await render()
    expect(container.textContent).toBe("")

    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1 })
    await getPendingStore().upsert(ACCOUNT, {}, record())
    await render()
    expect(container.textContent).toBe("")
  })

  it("tells a free-name user the relayer's cut is all that is left to pay, and leads to the address", async () => {
    h.amounts = { min: 5n * 10n ** 18n, fee: 10n * 10n ** 18n }
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
    saveRegistrationTerms({
      account: ACCOUNT,
      tag: "taga",
      deadline: Math.floor((Date.now() + 3 * DAY) / 1000),
      fee: String(5n * 10n ** 17n),
      minDeposit: String(45n * 10n ** 17n),
      feeWaived: true,
    })
    await act(async () => {
      await getPendingStore().upsert(ACCOUNT, {}, record())
    })
    await render()
    await settleReads()

    const body = notice("secure-name-notice")!
    expect(body).toContain("Activate account")
    // A live claim deadline is how long the amount stands, so the hero leads with it.
    expect(body).toContain("Amount held until")
    const earned = askedTotal("earned_tag")
    expect(body).toContain(due(earned))
    // The priced clause is everything the sweep takes: the schedule fee and the funding cut.
    expect(body).toContain(usd(5n * 10n ** 17n + h.deductions!.fpcCut))
    expect(body).toContain(usd(earned - 5n * 10n ** 17n - h.deductions!.fpcCut))
    expect(body).toContain("The tag is free.")
    await act(async () => container.querySelector("button")!.click())
    expect(h.navigate).toHaveBeenCalledWith("/claim/taga")
  })

  it("names a part-paid deposit while the total is still being priced", async () => {
    // The portal cut is unread, so an earned tag has no total yet. What is already at the address
    // is named meanwhile rather than left out.
    h.deductions = undefined
    h.amounts = { min: 5n * 10n ** 18n, fee: 10n * 10n ** 18n }
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
    saveRegistrationTerms({
      account: ACCOUNT,
      tag: "taga",
      deadline: Math.floor((Date.now() + 3 * DAY) / 1000),
      fee: String(5n * 10n ** 17n),
      minDeposit: String(45n * 10n ** 17n),
      feeWaived: true,
      depositAmount: String(4n * 10n ** 18n),
    })
    await act(async () => {
      await getPendingStore().upsert(ACCOUNT, {}, record())
    })
    await render()
    await settleReads()

    const body = notice("secure-name-notice")!
    expect(body).toContain(`${usd(4n * 10n ** 18n)} received`)
    expect(body).not.toContain(due(askedTotal("earned_tag")))
  })

  it("spins once the deposit is detected, instead of asking for it again", async () => {
    h.amounts = { min: 5n * 10n ** 18n, fee: 10n * 10n ** 18n }
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
    saveRegistrationTerms({
      account: ACCOUNT,
      tag: "taga",
      deadline: Math.floor((Date.now() + 3 * DAY) / 1000),
      fee: String(10n * 10n ** 18n),
      minDeposit: String(5n * 10n ** 18n),
      feeWaived: false,
    })
    // The L1 watcher stamped the deposit; no detection tick has promoted the record yet.
    await act(async () => {
      await getPendingStore().upsert(ACCOUNT, {}, record({ fundedAt: Date.now() }))
    })
    await render()
    await settleReads()

    expect(container.querySelector('[data-testid="deposit-detected"]')).not.toBeNull()
    expect(container.textContent).toContain("Deposit received")
    expect(container.textContent).toContain("Confirming it and registering @taga")
    // The money is in: the hero must not quote a price at someone who has already paid.
    expect(container.textContent).not.toContain("Activate account")
    expect(container.textContent).not.toContain(`Deposit ${due(askedTotal("standard"))}`)
  })

  it("a signed waived quote still totals its relay fee", async () => {
    h.amounts = { min: 5n * 10n ** 18n, fee: 10n * 10n ** 18n }
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
    saveRegistrationTerms({
      account: ACCOUNT,
      tag: "taga",
      deadline: Math.floor((Date.now() + 3 * DAY) / 1000),
      fee: "500000000000000000",
      minDeposit: "4500000000000000000",
      feeWaived: true,
    })
    await act(async () => {
      await getPendingStore().upsert(ACCOUNT, {}, record())
    })
    await render()
    await settleReads()
    const earned = askedTotal("earned_tag")
    const body = notice("secure-name-notice")!
    expect(body).toContain(due(earned))
    // The waived tag still owes the sweep fee, and the banner names it with the funding cut.
    expect(body).toContain(usd(5n * 10n ** 17n + h.deductions!.fpcCut))
    expect(body).toContain(usd(earned - 5n * 10n ** 17n - h.deductions!.fpcCut))
    expect(body).toContain("The tag is free.")
  })

  it("quotes the asked deposit while the schedule floor sits below it", async () => {
    // Staging's v9 schedule: a 14.5 floor the banner never prompts for.
    h.amounts = { min: 95n * 10n ** 17n, fee: 5n * 10n ** 18n }
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
    saveRegistrationTerms({
      account: ACCOUNT,
      tag: "taga",
      deadline: Math.floor((Date.now() + 5 * 3_600_000) / 1000),
      feeWaived: false,
    })
    await act(async () => {
      await getPendingStore().upsert(ACCOUNT, {}, record())
    })
    await render()
    await settleReads()
    const standard = askedTotal("standard")
    const body = notice("secure-name-notice")!
    expect(body).toContain(due(standard))
    expect(body).toContain(usd(standard - 5n * 10n ** 18n - h.deductions!.fpcCut))
    // The floor is what the chain takes, never what the banner prompts for.
    expect(body).not.toContain("14.5")
  })

  it("quotes the tag fee when nothing is waived, and goes away once the deposit is seen", async () => {
    h.amounts = { min: 5n * 10n ** 18n, fee: 10n * 10n ** 18n }
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
    saveRegistrationTerms({
      account: ACCOUNT,
      tag: "taga",
      deadline: Math.floor((Date.now() + 5 * 3_600_000) / 1000),
      feeWaived: false,
    })
    await act(async () => {
      await getPendingStore().upsert(ACCOUNT, {}, record())
    })
    await render()
    await settleReads()
    const standard = askedTotal("standard")
    const body = notice("secure-name-notice")!
    expect(body).toContain(due(standard))
    expect(body).toContain(usd(standard - 10n * 10n ** 18n - h.deductions!.fpcCut))

    await act(async () => {
      await getPendingStore().upsert(ACCOUNT, { phase: "funded", fundedAt: Date.now() })
    })
    // Funded and broadcast is precisely the claiming state, so the hero holds rather than leaves.
    expect(container.textContent).toContain("Claiming @taga")
  })

  it("names the ask alone for a registration no claim was signed for, reading no schedule", async () => {
    h.amounts = { min: 5n * 10n ** 18n, fee: 10n * 10n ** 18n }
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
    await act(async () => {
      await getPendingStore().upsert(ACCOUNT, {}, record())
    })
    await render()
    await settleReads()
    const body = notice("secure-name-notice")!
    expect(body).toContain(due(askedTotal("standard")))
    expect(h.scheduleReads).toBe(0)
    // Neither half of the split the controller would price: no fee, no opening balance.
    expect(body).not.toContain(usd(10n * 10n ** 18n))
    expect(body).not.toContain(usd(askedTotal("standard") - 10n * 10n ** 18n - 25n * 10n ** 16n))
  })

  it("withholds the opening balance until the funding cut is read", async () => {
    h.deductions = undefined
    h.amounts = { min: 5n * 10n ** 18n, fee: 10n * 10n ** 18n }
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
    saveRegistrationTerms({
      account: ACCOUNT,
      tag: "taga",
      deadline: Math.floor((Date.now() + 5 * 3_600_000) / 1000),
      feeWaived: false,
    })
    await act(async () => {
      await getPendingStore().upsert(ACCOUNT, {}, record())
    })
    await render()
    await settleReads()
    const body = notice("secure-name-notice")!
    expect(body).toContain(due(askedTotal("standard")))
    // Both halves of the split are netted off the cut, so both wait for it rather than quoting a
    // figure that moves once it lands.
    expect(body).not.toContain(usd(10n * 10n ** 18n))
    expect(body).not.toContain("opening balance")
  })

  it("states the minimum less the funding cut as the opening balance", async () => {
    h.deductions = { fpcCut: 2n * 10n ** 18n }
    h.amounts = { min: 5n * 10n ** 18n, fee: 10n * 10n ** 18n }
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
    saveRegistrationTerms({
      account: ACCOUNT,
      tag: "taga",
      deadline: Math.floor((Date.now() + 5 * 3_600_000) / 1000),
      feeWaived: false,
    })
    await act(async () => {
      await getPendingStore().upsert(ACCOUNT, {}, record())
    })
    await render()
    await settleReads()
    expect(notice("secure-name-notice")).toContain(
      usd(askedTotal("standard") - 10n * 10n ** 18n - h.deductions!.fpcCut),
    )
  })

  it("splits the standard ask into everything the sweep takes and the balance left", async () => {
    const fee = 49n * 10n ** 17n
    h.deductions = { fpcCut: 10n ** 17n }
    h.amounts = { min: 5n * 10n ** 18n, fee }
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
    saveRegistrationTerms({
      account: ACCOUNT,
      tag: "taga",
      deadline: Math.floor((Date.now() + 5 * 3_600_000) / 1000),
      feeWaived: false,
    })
    await act(async () => {
      await getPendingStore().upsert(ACCOUNT, {}, record())
    })
    await render()
    await settleReads()
    const total = askedTotal("standard")
    const cut = h.deductions!.fpcCut
    expect(notice("secure-name-notice")).toContain(
      `Deposit ${due(total)}: ${usd(fee + cut)} fee plus ${usd(
        total - fee - cut,
      )} opening balance.`,
    )
  })

  it("names the earned split as a fee, the tag free", async () => {
    const fee = 5n * 10n ** 17n
    h.deductions = { fpcCut: 10n ** 17n }
    h.amounts = { min: 45n * 10n ** 17n, fee }
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
    saveRegistrationTerms({
      account: ACCOUNT,
      tag: "taga",
      deadline: Math.floor((Date.now() + 5 * 3_600_000) / 1000),
      fee: String(fee),
      minDeposit: String(45n * 10n ** 17n),
      feeWaived: true,
    })
    await act(async () => {
      await getPendingStore().upsert(ACCOUNT, {}, record())
    })
    await render()
    await settleReads()
    const total = askedTotal("earned_tag")
    const cut = h.deductions!.fpcCut
    const body = notice("secure-name-notice")!
    expect(body).toContain(
      `Deposit ${due(total)}: ${usd(fee + cut)} fee plus ${usd(
        total - fee - cut,
      )} opening balance.`,
    )
    expect(body).toContain("The tag is free.")
  })
})

describe("SecureNameNoticeCard — deposit admission", () => {
  it.each(["reopen", "mounted", "expired"])(
    "keeps a paid registration pending on %s",
    async (state) => {
      saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
      saveRegistrationTerms({
        account: ACCOUNT,
        tag: "taga",
        deadline: state === "expired" ? 1 : 4102444800,
        fee: "10000000000000000000",
        minDeposit: "5000000000000000000",
        feeWaived: false,
      })
      await getPendingStore().upsert(ACCOUNT, {}, record())
      const original = getPendingStore().current()!
      const terms = loadRegistrationTerms(ACCOUNT)
      if (state === "mounted") {
        await render()
        await settleReads()
        expect(notice("secure-name-notice")).toContain(due(askedTotal("standard")))
      }
      await act(async () => {
        recordDepositAdmission(original, 5n * 10n ** 18n)
      })
      if (state !== "mounted") await render()
      expect(notice("registration-pending-notice")).toBeDefined()
      // Paid and admitted: neither the ask nor the past-deadline refresh replaces the pending hero.
      expect(notice("secure-name-notice")).toBeUndefined()
      await act(async () => container.querySelector("button")!.click())
      expect(h.navigate).toHaveBeenCalledWith("/claim/taga?recovery=1")
      expect(getPendingStore().current()).toEqual(original)
      expect(loadRegistrationTerms(ACCOUNT)).toEqual(terms)
    },
  )

  it("asks for the deposit again once a refunded registration resumes", async () => {
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
    h.amounts = { min: 5n * 10n ** 18n, fee: 10n * 10n ** 18n }
    const legacy = record({ fee: "500000000000000000" })
    await getPendingStore().upsert(ACCOUNT, {}, legacy)
    const rail = SIPADepositStore.get(webStorage)
    await rail.load()
    await rail.upsert(
      legacy.sipaAddress as Hex,
      { phase: "recovered" },
      {
        recipientL2Address: L2_ADDRESS,
        tokenAddress: legacy.depositToken,
        tokenSymbol: "DAI",
        l1ChainId: 11155111,
        messageSecret: legacy.nameHash,
        recoveryAddress: ACCOUNT,
        recipientHash: legacy.nameHash,
        amount: "5",
        recoveryTxHash: legacy.nameHash,
        startTime: 1,
      },
    )
    const terms = {
      account: ACCOUNT,
      tag: "taga",
      deadline: Math.floor((Date.now() + 3 * DAY) / 1000),
      fee: "500000000000000000",
      feeWaived: true,
      earnedExpected: true,
    }
    // The refund is history and the address wants its deposit.
    saveRegistrationTerms({ ...terms, minDeposit: "4500000000000000000" })
    await render()
    await settleReads()
    const earned = askedTotal("earned_tag")
    const body = notice("secure-name-notice")!
    expect(body).toContain(due(earned))
    expect(body).toContain(usd(earned - 5n * 10n ** 17n - h.deductions!.fpcCut))
    expect(body).toContain("The tag is free.")
    expect(body).not.toContain("Do not send another deposit")
  })

  it("does not use another deposit address's receipt", async () => {
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
    h.amounts = { min: 5n * 10n ** 18n, fee: 10n * 10n ** 18n }
    await getPendingStore().upsert(ACCOUNT, {}, record())
    recordDepositAdmission(
      { ...getPendingStore().current()!, sipaAddress: "0xother" },
      5n * 10n ** 18n,
    )
    await render()
    await settleReads()
    expect(notice("secure-name-notice")).toContain(due(askedTotal("standard")))
    expect(notice("registration-pending-notice")).toBeUndefined()
  })
})

describe("registration deposit entry — deposit admission", () => {
  it.each([true, false])(
    "payment controls follow this registration's admission: %s",
    async (admitted) => {
      saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
      saveRegistrationTerms({
        account: ACCOUNT,
        tag: "taga",
        deadline: 4102444800,
        fee: "10000000000000000000",
        minDeposit: "5000000000000000000",
        feeWaived: false,
        depositAmount: "5000000000000000000",
      })
      await getPendingStore().upsert(ACCOUNT, {}, record({ fee: "10000000000000000000" }))
      const original = getPendingStore().current()!
      const saved = loadRegistrationTerms(ACCOUNT)
      recordDepositAdmission(
        { ...original, ...(admitted ? {} : { sipaAddress: "0xother" }) },
        5n * 10n ** 18n,
      )
      await act(async () =>
        root.render(
          <MemoryRouter>
            <DepositFeed />
          </MemoryRouter>,
        ),
      )
      await settleReads()
      await act(async () => container.querySelector("button")!.click())
      expect(container.querySelector("[data-testid='deposit-detail']")).not.toBeNull()
      if (admitted) expect(h.detailPay).toBeUndefined()
      else expect(h.detailPay?.total).toBe(askedTotal("standard"))
      expect(getPendingStore().current()).toEqual(original)
      expect(loadRegistrationTerms(ACCOUNT)).toEqual(saved)
    },
  )

  /** The feed row for one registration, with the terms and the deposit it has been stamped with. */
  const feedRow = async (over: {
    deposited: bigint
    fee?: string
    minDeposit?: string
    feeWaived?: boolean
  }) => {
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
    saveRegistrationTerms({
      account: ACCOUNT,
      tag: "taga",
      deadline: 4102444800,
      fee: over.fee ?? "10000000000000000000",
      minDeposit: over.minDeposit ?? "5000000000000000000",
      feeWaived: over.feeWaived ?? false,
      depositAmount: String(over.deposited),
    })
    await getPendingStore().upsert(ACCOUNT, {}, record({ fee: over.fee ?? "10000000000000000000" }))
    await act(async () =>
      root.render(
        <MemoryRouter>
          <DepositFeed />
        </MemoryRouter>,
      ),
    )
    await settleReads()
    return notice("registration-row-amount")
  }

  it("projects the credit once the deposit clears the floor", async () => {
    // The whole ask deposited, against a 10 DAI fee and the portal's cut: the sweep credits the rest.
    const amount = await feedRow({ deposited: askedTotal("standard") })
    const credit = askedTotal("standard") - 10n * 10n ** 18n - h.deductions!.fpcCut
    expect(amount).toContain(formatUnits(credit, 18))
  })

  it("shows the deposited gross unsigned for a deposit the chain would refuse", async () => {
    // Short of the floor, so nothing is credited — but every figure is known, and the row reads as
    // an incomplete deposit rather than a read still running.
    const amount = await feedRow({ deposited: 5n * 10n ** 18n })
    expect(amount).toBe("$5")
  })

  it("names no credit while the portal's cut is unread", async () => {
    h.deductions = undefined
    const amount = await feedRow({ deposited: askedTotal("standard") })
    expect(amount).toBe(DETECTING_AMOUNT)
  })

  it("names the deposited gross when no schedule is signed and none is being read", async () => {
    // Deadline 0: a stamped record, so nothing signed a schedule and nothing reads the chain's.
    // The row is settled at what arrived rather than promising a figure no read will bring.
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
    saveRegistrationTerms({
      account: ACCOUNT,
      tag: "taga",
      deadline: 0,
      feeWaived: false,
      depositAmount: String(5n * 10n ** 18n),
    })
    await getPendingStore().upsert(ACCOUNT, {}, record())
    await act(async () =>
      root.render(
        <MemoryRouter>
          <DepositFeed />
        </MemoryRouter>,
      ),
    )
    await settleReads()

    expect(h.scheduleReads).toBe(0)
    expect(notice("registration-row-amount")).toBe("$5")
  })

  it("names the deposited gross once the chain answers a fee this address is not committed to", async () => {
    // The read landed and prices another fee, so nothing will price this record: the row is
    // settled at what arrived instead of holding the placeholder.
    h.amounts = { min: 5n * 10n ** 18n, fee: 7n * 10n ** 18n }
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
    saveRegistrationTerms({
      account: ACCOUNT,
      tag: "taga",
      deadline: 4102444800,
      feeWaived: false,
      depositAmount: String(5n * 10n ** 18n),
    })
    await getPendingStore().upsert(ACCOUNT, {}, record({ fee: String(5n * 10n ** 18n) }))
    await act(async () =>
      root.render(
        <MemoryRouter>
          <DepositFeed />
        </MemoryRouter>,
      ),
    )
    await settleReads()

    expect(h.scheduleReads).toBeGreaterThan(0)
    expect(notice("registration-row-amount")).toBe("$5")
  })

  it("quotes the earned ask for a waived tag the deployment's own schedule prices", async () => {
    // A stored waiver whose signed schedule is unpriced falls back to the chain's, whose floor
    // sits under the earned ask, so the ask is what the pay figure names.
    h.amounts = { min: 44n * 10n ** 17n, fee: 5n * 10n ** 17n }
    await feedRow({ deposited: 10n ** 18n, feeWaived: true, fee: "0", minDeposit: "0" })
    await act(async () => container.querySelector("button")!.click())
    expect(h.detailPay?.total).toBe(askedTotal("earned_tag"))
  })

  it("asks for nothing where the deployment prices no registration a sweep could take", async () => {
    // Zero immutables: this deployment takes no registration by deposit, so the detail withholds
    // the pay block rather than naming a figure no sweep would accept.
    h.amounts = { min: 0n, fee: 0n }
    await feedRow({ deposited: 10n ** 18n, feeWaived: true, fee: "0", minDeposit: "0" })
    await act(async () => container.querySelector("button")!.click())
    expect(h.detailPay).toBeUndefined()
  })

  it("asks for nothing where the schedule's fee sits under the relayer's sweep fee", async () => {
    // A fee below the cut the sweep pays can never fund one, whatever reaches the address.
    h.amounts = { min: 44n * 10n ** 17n, fee: 10n ** 17n }
    h.sweepFee = 5n * 10n ** 17n
    await feedRow({ deposited: 10n ** 18n, feeWaived: true, fee: "0", minDeposit: "0" })
    await act(async () => container.querySelector("button")!.click())
    expect(h.detailPay).toBeUndefined()
  })
})

describe("SecureNameNoticeCard — a quote past its deadline", () => {
  it("offers the refresh rather than saying the name was lost", async () => {
    h.amounts = { min: 44n * 10n ** 17n, fee: 5n * 10n ** 17n }
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
    saveRegistrationTerms({
      account: ACCOUNT,
      tag: "taga",
      deadline: Math.floor(Date.now() / 1000) - 60,
      feeWaived: true,
    })
    await act(async () => {
      await getPendingStore().upsert(ACCOUNT, {}, record())
    })
    await render()
    // The deadline is the claim signature's, never the 7-day hold, so nothing here says the tag
    // was given up.
    expect(container.textContent).not.toContain("free again")
    expect(container.textContent).toContain("refresh")
    // The banner is the control now, so the whole card is the click target.
    expect(container.querySelector("button")?.getAttribute("aria-label")).toBe("Activate @taga")
    await act(async () => container.querySelector("button")!.click())
    expect(h.navigate).toHaveBeenCalledWith("/claim/taga")
  })

  it("says activation is paused where this deployment prices no registration", async () => {
    h.amounts = { min: 0n, fee: 0n }
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
    saveRegistrationTerms({
      account: ACCOUNT,
      tag: "taga",
      deadline: Math.floor((Date.now() + 3 * DAY) / 1000),
    })
    await act(async () => {
      await getPendingStore().upsert(ACCOUNT, {}, record())
    })
    await render()
    await settleReads()
    expect(notice("secure-name-notice")).toContain(REGISTRATIONS_PAUSED_NOTICE)
    expect(notice("secure-name-notice")).not.toContain(due(askedTotal("standard")))
  })
})

describe("formatRemaining", () => {
  it("picks the unit by scale and goes empty past the deadline", () => {
    const now = 1_000_000_000_000
    expect(formatRemaining(now + 30 * 60_000, now)).toBe("30 minutes")
    expect(formatRemaining(now + 90 * 60_000, now)).toBe("2 hours")
    expect(formatRemaining(now + 47 * 3_600_000, now)).toBe("47 hours")
    expect(formatRemaining(now + 3 * DAY, now)).toBe("3 days")
    expect(formatRemaining(now + 2 * DAY, now)).toBe("2 days")
    expect(formatRemaining(now, now)).toBe("")
  })
})

describe("SecureNameNoticeCard — the lead line", () => {
  const liveTerms = {
    account: ACCOUNT,
    tag: "taga",
    fee: String(5n * 10n ** 17n),
    minDeposit: String(45n * 10n ** 17n),
    feeWaived: true,
  }

  it("leads with how long the amount is held while the quote is live", async () => {
    const deadline = Math.floor((Date.now() + 3 * DAY) / 1000)
    h.amounts = { min: 45n * 10n ** 17n, fee: 5n * 10n ** 17n }
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
    saveRegistrationTerms({ ...liveTerms, deadline })
    await act(async () => {
      await getPendingStore().upsert(ACCOUNT, {}, record())
    })
    await render()
    await settleReads()
    const body = notice("secure-name-notice")!
    expect(body).toContain(
      `Amount held until ${formatDateLabel(deadline * 1000)}, ${formatTimeLabel(deadline * 1000)}.`,
    )
    expect(body).not.toContain("to keep @taga")
  })

  it("prompts for the total where no deadline holds it", async () => {
    h.amounts = { min: 5n * 10n ** 18n, fee: 10n * 10n ** 18n }
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
    saveRegistrationTerms({ account: ACCOUNT, tag: "taga", deadline: 0, feeWaived: false })
    await act(async () => {
      await getPendingStore().upsert(ACCOUNT, {}, record())
    })
    await render()
    await settleReads()
    const body = notice("secure-name-notice")!
    expect(body).toContain(`Deposit at least ${due(askedTotal("standard"))} to keep @taga.`)
    expect(body).not.toContain("Amount held until")
  })

  it("says nothing above the split while the total is still unpriced", async () => {
    // A waived tag prices against the funding cut, so an unread cut leaves no total to prompt for.
    h.deductions = undefined
    h.amounts = { min: 45n * 10n ** 17n, fee: 5n * 10n ** 17n }
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
    saveRegistrationTerms({ ...liveTerms, deadline: 0 })
    await act(async () => {
      await getPendingStore().upsert(ACCOUNT, {}, record())
    })
    await render()
    await settleReads()
    const body = notice("secure-name-notice")!
    expect(body).toContain("Confirming your deposit amount.")
    expect(body).not.toContain("Deposit")
    expect(body).not.toContain("Amount held until")
  })
})

describe("SecureNameNoticeCard — unpublished registration", () => {
  const liveTerms = () =>
    saveRegistrationTerms({
      account: ACCOUNT,
      tag: "taga",
      deadline: Math.floor((Date.now() + DAY) / 1000),
      fee: String(10n * 10n ** 18n),
      minDeposit: String(5n * 10n ** 18n),
      feeWaived: false,
    })
  const renderHome = (onActivate: () => void) =>
    act(async () => {
      root.render(
        <MemoryRouter>
          <SecureNameNoticeCard onActivate={onActivate} />
        </MemoryRouter>,
      )
    })

  it.each([
    ["past its retries", { retries: 3, startTime: Date.now() - 3_600_000 }],
    ["past its age", { retries: 0, startTime: Date.now() - 3 * DAY }],
  ])(
    "an unpublished registration %s leads to the pending step's retry, not the payment sheet",
    async (_, over) => {
      h.amounts = { min: 5n * 10n ** 18n, fee: 10n * 10n ** 18n }
      saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
      liveTerms()
      await getPendingStore().upsert(ACCOUNT, {}, record({ broadcast: false, ...over }))
      const onActivate = vi.fn()
      await renderHome(onActivate)
      await settleReads()
      const text = container.textContent!
      expect(text).toContain("Activate account")
      expect(text).toContain("Amount held until")
      expect(text).toContain("Your deposit address was not published. Check on it to try again.")
      expect(text).not.toContain(`Deposit ${due(askedTotal("standard"))}`)
      await act(async () => container.querySelector("button")!.click())
      expect(onActivate).not.toHaveBeenCalled()
      expect(h.navigate).toHaveBeenCalledWith("/claim/taga")
    },
  )

  it.each([
    ["published", { broadcast: true }],
    ["still being re-sent in the background", { broadcast: false, retries: 1 }],
  ])("a registration %s opens the payment sheet", async (_, over) => {
    h.amounts = { min: 5n * 10n ** 18n, fee: 10n * 10n ** 18n }
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
    liveTerms()
    await getPendingStore().upsert(ACCOUNT, {}, record(over))
    const onActivate = vi.fn()
    await renderHome(onActivate)
    await settleReads()
    const total = askedTotal("standard")
    const spent = 10n * 10n ** 18n + h.deductions!.fpcCut
    expect(container.textContent).toContain(
      `Deposit ${due(total)}: ${usd(spent)} fee plus ${usd(total - spent)} opening balance.`,
    )
    expect(container.textContent).not.toContain("was not published")
    await act(async () => container.querySelector("button")!.click())
    expect(onActivate).toHaveBeenCalledTimes(1)
    expect(h.navigate).not.toHaveBeenCalled()
  })

  it("an unpublished registration past its quote asks for the refresh first", async () => {
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
    saveRegistrationTerms({
      account: ACCOUNT,
      tag: "taga",
      deadline: Math.floor(Date.now() / 1000) - 60,
      feeWaived: false,
    })
    await getPendingStore().upsert(ACCOUNT, {}, record({ broadcast: false, retries: 3 }))
    const onActivate = vi.fn()
    await renderHome(onActivate)
    expect(container.textContent).toContain("Refresh your deposit")
    expect(container.textContent).not.toContain("was not published")
    await act(async () => container.querySelector("button")!.click())
    expect(onActivate).not.toHaveBeenCalled()
    expect(h.navigate).toHaveBeenCalledWith("/claim/taga")
  })
})

describe("SecureNameNoticeCard — swept deposit", () => {
  const SWEEP = `0x${"33".repeat(32)}` as Hex
  const paidName = (deadline = Math.floor((Date.now() + DAY) / 1000)) => {
    h.amounts = { min: 5n * 10n ** 18n, fee: 10n * 10n ** 18n }
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
    saveRegistrationTerms({
      account: ACCOUNT,
      tag: "taga",
      deadline,
      fee: String(10n * 10n ** 18n),
      minDeposit: String(5n * 10n ** 18n),
      feeWaived: false,
    })
  }
  const renderHome = (onActivate: () => void) =>
    act(async () => {
      root.render(
        <MemoryRouter>
          <SecureNameNoticeCard onActivate={onActivate} />
        </MemoryRouter>,
      )
    })
  const expectReported = () => {
    expect(container.querySelector('[data-testid="deposit-detected"]')).not.toBeNull()
    expect(container.textContent).toContain("Deposit received")
    expect(container.textContent).toContain("Confirming it and registering @taga")
    expect(container.textContent).not.toContain("Activate account")
    expect(container.textContent).not.toContain(`Deposit ${due(askedTotal("standard"))}`)
  }

  it.each(["reopened", "already mounted"])(
    "a sweep recorded before the registry confirms it is reported, not priced again (%s)",
    async (when) => {
      paidName()
      await getPendingStore().upsert(ACCOUNT, {}, record())
      if (when === "already mounted") {
        await render()
        await settleReads()
        expect(container.textContent).toContain(`Deposit ${due(askedTotal("standard"))}`)
      }
      await act(async () => {
        await getPendingStore().upsert(ACCOUNT, { sweptAt: Date.now(), sweepTxHash: SWEEP })
      })
      if (when === "reopened") await render()
      await settleReads()
      expectReported()
    },
  )

  it("a swept deposit is neither stale nor unpublished, and still opens the sheet", async () => {
    paidName(Math.floor(Date.now() / 1000) - 60)
    await getPendingStore().upsert(
      ACCOUNT,
      {},
      record({ broadcast: false, retries: 3, sweptAt: Date.now(), sweepTxHash: SWEEP }),
    )
    const onActivate = vi.fn()
    await renderHome(onActivate)
    await settleReads()
    expectReported()
    expect(container.textContent).not.toContain("Refresh your deposit")
    expect(container.textContent).not.toContain("was not published")
    await act(async () => container.querySelector("button")!.click())
    expect(onActivate).toHaveBeenCalledTimes(1)
    expect(h.navigate).not.toHaveBeenCalled()
  })
})

describe("SecureNameNoticeCard — required amount", () => {
  it("an ask that is not a whole cent is asked for rounded up", async () => {
    vi.stubEnv("VITE_REGISTRATION_ASK_DEPOSIT_TOTAL", String(15n * 10n ** 18n + 4n * 10n ** 15n))
    h.amounts = { min: 5n * 10n ** 18n, fee: 10n * 10n ** 18n }
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
    saveRegistrationTerms({
      account: ACCOUNT,
      tag: "taga",
      deadline: Math.floor((Date.now() + DAY) / 1000),
      fee: String(10n * 10n ** 18n),
      minDeposit: String(5n * 10n ** 18n),
      feeWaived: false,
    })
    await getPendingStore().upsert(ACCOUNT, {}, record())
    await render()
    await settleReads()
    const total = askedTotal("standard")
    // The ask really does land between cents, so the two formatters disagree on it.
    expect(due(total)).not.toBe(usd(total))
    expect(notice("secure-name-notice")).toContain(`Deposit ${due(total)}:`)
  })
})

describe("SecureNameNoticeCard — a ticket-funded name", () => {
  const ONE = 10n ** 18n
  const pendingName = async (over: Partial<PendingRegistrationRecord> = {}) => {
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
    await act(async () => {
      await getPendingStore().upsert(ACCOUNT, {}, record(over))
    })
  }
  const ticketTerms = (over: Record<string, unknown> = {}) =>
    saveRegistrationTerms({
      account: ACCOUNT,
      tag: "taga",
      deadline: Math.floor(Date.now() / 1000) + 7200,
      fee: (ONE / 2n).toString(),
      minDeposit: "0",
      feeWaived: true,
      paylinkFunded: true,
      paylinkId: "id:paylink-frag",
      ...over,
    })
  const stash = () =>
    stashTicketSignup({
      fragment: "paylink-frag",
      threshold: (2n * ONE).toString(),
      schedule: { fee: (ONE / 2n).toString(), minDeposit: "0" },
      amount: (3n * ONE).toString(),
    })
  const state = () =>
    container.querySelector('[data-testid="secure-name-notice"]')?.getAttribute("data-ticket-state")

  beforeEach(() => {
    sessionStorage.clear()
  })

  it("never asks for a deposit: the link's claim funds the name", async () => {
    await pendingName()
    ticketTerms()
    await render()
    await settleReads()
    expect(state()).toBe("missing_link")
    expect(container.textContent).toContain("Open your payment link")
    expect(container.textContent).not.toContain(due(askedTotal("earned_tag")))
    expect(container.textContent).not.toContain("Deposit")

    stash()
    await render()
    await settleReads()
    expect(state()).toBe("ready")
    expect(container.textContent).toContain("Claim your payment")
    expect(container.textContent).not.toContain("Deposit")

    // The link reopened on a tab that lost its marker is the same link.
    sessionStorage.clear()
    stashClaimLink("paylink-frag")
    await render()
    await settleReads()
    expect(state()).toBe("ready")
    stashClaimLink("another-link")
    await render()
    await settleReads()
    expect(state()).toBe("missing_link")
  })

  it("shows progress once the burn is submitted, while the address still reads zero", async () => {
    await pendingName({ fundedAt: Date.now() })
    ticketTerms()
    stash()
    h.balance = 0n
    await render()
    await settleReads()
    expect(state()).toBe("submitted")
    expect(container.textContent).toContain("Registration pending")
    expect(container.textContent).toContain("Nothing to send")
  })

  it("keeps a blocked, lapsed or unpublished binding a ticket, and says what to do", async () => {
    await pendingName()
    ticketTerms({ paylinkBlocked: true })
    stash()
    await render()
    await settleReads()
    expect(state()).toBe("blocked")
    expect(container.textContent).toContain("cannot fund @taga")

    // A block outlasts every write that does not lift it; lifted, a lapsed quote asks for renewal.
    ticketTerms({ deadline: Math.floor(Date.now() / 1000) - 60 })
    await render()
    await settleReads()
    expect(state()).toBe("blocked")
    ticketTerms({ deadline: Math.floor(Date.now() / 1000) - 60, paylinkBlocked: false })
    await render()
    await settleReads()
    expect(state()).toBe("renew")
    expect(container.textContent).toContain("Refresh your reservation")

    ticketTerms()
    await act(async () => {
      await getPendingStore().upsert(ACCOUNT, { broadcast: false })
    })
    await render()
    await settleReads()
    expect(state()).toBe("unpublished")
    expect(container.textContent).toContain("was not published")
  })

  it("leads to the activation prompt when one is offered, else to the pending step", async () => {
    await pendingName()
    ticketTerms()
    stash()
    const onActivate = vi.fn()
    await act(async () => {
      root.render(
        <MemoryRouter>
          <SecureNameNoticeCard onActivate={onActivate} />
        </MemoryRouter>,
      )
    })
    await settleReads()
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="secure-name-notice"]')!.click()
    })
    expect(onActivate).toHaveBeenCalledOnce()
    expect(h.navigate).not.toHaveBeenCalled()
  })
})
