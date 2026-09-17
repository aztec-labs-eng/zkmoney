import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  PendingRegistrationStore,
  SIPADepositStore,
  type PendingRegistrationRecord,
} from "@obsidion/front-core"
import type { Hex } from "viem"
import {
  REGISTRATION_EARNED_DEPOSIT_TOTAL,
  REGISTRATION_FEE,
  REGISTRATION_MIN,
} from "@obsidion/core/constants"

const h = vi.hoisted(() => ({
  navigate: vi.fn(),
  config: { network: "testnet", l1Chain: { name: "Sepolia" }, rpId: "localhost" },
  amounts: { minimum: 0n, fee: 0n },
  detailPay: undefined as { total: bigint } | undefined,
  /** What the fake token answers for balanceOf(sipa). */
  balance: 0n,
}))

vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => h.navigate,
}))
vi.mock("../src/config/env", () => ({
  getConfig: () => h.config,
}))
vi.mock("../src/config/oxideTuple", () => ({
  getOxideTuple: async () => ({ registry: "0x00000000000000000000000000000000000000e4" }),
  requireTupleField: (tuple: Record<string, string>, key: string) => tuple[key],
  l1PublicClient: () => ({
    readContract: async ({ functionName }: { functionName: string }) =>
      functionName === "REGISTRATION_MIN"
        ? h.amounts.minimum
        : functionName === "REGISTRATION_FEE"
        ? h.amounts.fee
        : h.balance,
  }),
}))
vi.mock("@obsidion/web-ds", () => ({
  ActivityListRow: ({ onClick }: { onClick: () => void }) => (
    <button onClick={onClick}>Registration deposit</button>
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
  useSweepDeductions: () => undefined,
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
const { formatUsdAmount } = await import("../src/features/onboarding/steps/DepositTermsRows")

const ACCOUNT = "0x00000000000000000000000000000000000000f1"
const L2_ADDRESS = `0x${"22".repeat(32)}` as Hex
const DAY = 86_400_000

/** The relayer's sweep cut the reduced quotes sign; minDeposit is the earned total less it. */
const RELAYER_CUT = 5n * 10n ** 17n
const EARNED_MIN = REGISTRATION_EARNED_DEPOSIT_TOTAL - RELAYER_CUT
const PAID_TOTAL = REGISTRATION_MIN + REGISTRATION_FEE
/** Dollar label as the card renders it, off the same formatter. */
const usd = (v: bigint) => formatUsdAmount(v, 18)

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
  vi.stubEnv("VITE_REGISTRATION_MIN", "")
  vi.stubEnv("VITE_REGISTRATION_FEE", "")
  ;(PendingRegistrationStore as unknown as { instance: unknown }).instance = null
  ;(SIPADepositStore as unknown as { instance: unknown }).instance = null
  localStorage.clear()
  await getPendingStore().load()
  h.amounts = { minimum: 0n, fee: 0n }
  h.balance = 0n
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
  it("renders nothing without a pending identity waiting on its deposit", async () => {
    await render()
    expect(container.textContent).toBe("")

    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1 })
    await getPendingStore().upsert(ACCOUNT, {}, record())
    await render()
    expect(container.textContent).toBe("")
  })

  it("tells a free-name user the relayer's cut is all that is left to pay, and leads to the address", async () => {
    h.amounts = { minimum: REGISTRATION_MIN, fee: REGISTRATION_FEE }
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
    saveRegistrationTerms({
      account: ACCOUNT,
      tag: "taga",
      deadline: Math.floor((Date.now() + 3 * DAY) / 1000),
      fee: String(RELAYER_CUT),
      minDeposit: String(REGISTRATION_MIN),
      feeWaived: true,
    })
    await act(async () => {
      await getPendingStore().upsert(ACCOUNT, {}, record())
    })
    await render()
    await settleReads()

    expect(container.textContent).toContain("Activate account")
    expect(container.textContent).toContain("Reserved until")
    expect(container.textContent).toContain(
      `Deposit ${usd(REGISTRATION_MIN + RELAYER_CUT)}: ${usd(RELAYER_CUT)} network fee plus ${usd(
        REGISTRATION_MIN,
      )} opening balance. The tag is free.`,
    )
    await act(async () => container.querySelector("button")!.click())
    expect(h.navigate).toHaveBeenCalledWith("/claim/taga")
  })

  it("a signed waived quote still totals its relay fee", async () => {
    h.amounts = { minimum: REGISTRATION_MIN, fee: REGISTRATION_FEE }
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
    saveRegistrationTerms({
      account: ACCOUNT,
      tag: "taga",
      deadline: Math.floor((Date.now() + 3 * DAY) / 1000),
      fee: String(RELAYER_CUT),
      minDeposit: String(EARNED_MIN),
      feeWaived: true,
    })
    await act(async () => {
      await getPendingStore().upsert(ACCOUNT, {}, record())
    })
    await render()
    await settleReads()
    expect(container.textContent).toContain(
      `Deposit ${usd(REGISTRATION_EARNED_DEPOSIT_TOTAL)}: ${usd(
        RELAYER_CUT,
      )} network fee plus ${usd(EARNED_MIN)} opening balance. The tag is free.`,
    )
  })

  it("quotes the tag fee when nothing is waived, and goes away once the deposit is seen", async () => {
    h.amounts = { minimum: REGISTRATION_MIN, fee: REGISTRATION_FEE }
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
    expect(container.textContent).toContain(
      `Deposit ${usd(PAID_TOTAL)}: ${usd(REGISTRATION_FEE)} tag plus ${usd(
        REGISTRATION_MIN,
      )} opening balance.`,
    )

    await act(async () => {
      await getPendingStore().upsert(ACCOUNT, { phase: "funded", fundedAt: Date.now() })
    })
    // Funded and broadcast is precisely the claiming state, so the hero holds rather than leaves.
    expect(container.textContent).toContain("Claiming @taga")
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
        fee: String(REGISTRATION_FEE),
        minDeposit: String(REGISTRATION_MIN),
        feeWaived: false,
      })
      await getPendingStore().upsert(ACCOUNT, {}, record())
      const original = getPendingStore().current()!
      const terms = loadRegistrationTerms(ACCOUNT)
      if (state === "mounted") {
        await render()
        await settleReads()
        expect(container.textContent).toContain(`Deposit ${usd(PAID_TOTAL)}`)
      }
      await act(async () => {
        recordDepositAdmission(original, REGISTRATION_EARNED_DEPOSIT_TOTAL)
      })
      if (state !== "mounted") await render()
      expect(container.textContent).toContain("Registration needs recovery")
      expect(container.textContent).toContain("Recover the old deposit")
      expect(container.textContent).not.toContain(`Deposit ${usd(PAID_TOTAL)}`)
      expect(container.textContent).not.toContain("is free again")
      await act(async () => container.querySelector("button")!.click())
      expect(h.navigate).toHaveBeenCalledWith("/claim/taga?recovery=1")
      expect(getPendingStore().current()).toEqual(original)
      expect(loadRegistrationTerms(ACCOUNT)).toEqual(terms)
    },
  )

  it("asks for the deposit again once a refunded registration resumes under the corrected quote", async () => {
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
    h.amounts = { minimum: REGISTRATION_MIN, fee: REGISTRATION_FEE }
    const legacy = record({ fee: String(RELAYER_CUT) })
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
      fee: String(RELAYER_CUT),
      feeWaived: true,
      earnedExpected: true,
    }
    // The legacy 0.5 + 5 quote still owes its restart.
    saveRegistrationTerms({ ...terms, minDeposit: String(REGISTRATION_MIN) })
    await render()
    await settleReads()
    expect(container.textContent).toContain("Registration needs recovery")
    expect(container.textContent).toContain("The old deposit was recovered")
    // Resumed under the corrected quote: the refund is history and the address wants its deposit.
    await act(async () => {
      saveRegistrationTerms({ ...terms, minDeposit: String(EARNED_MIN) })
    })
    await settleReads()
    expect(container.textContent).toContain(
      `Deposit ${usd(REGISTRATION_EARNED_DEPOSIT_TOTAL)}: ${usd(
        RELAYER_CUT,
      )} network fee plus ${usd(EARNED_MIN)} opening balance. The tag is free.`,
    )
    expect(container.textContent).not.toContain("Do not send another deposit")
  })

  it("does not use another deposit address's receipt", async () => {
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
    h.amounts = { minimum: REGISTRATION_MIN, fee: REGISTRATION_FEE }
    await getPendingStore().upsert(ACCOUNT, {}, record())
    recordDepositAdmission(
      { ...getPendingStore().current()!, sipaAddress: "0xother" },
      REGISTRATION_EARNED_DEPOSIT_TOTAL,
    )
    await render()
    await settleReads()
    expect(container.textContent).toContain(`Deposit ${usd(PAID_TOTAL)}`)
    expect(container.textContent).not.toContain("Registration needs recovery")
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
        fee: String(REGISTRATION_FEE),
        minDeposit: String(REGISTRATION_MIN),
        feeWaived: false,
        depositAmount: String(REGISTRATION_EARNED_DEPOSIT_TOTAL),
      })
      await getPendingStore().upsert(ACCOUNT, {}, record({ fee: String(REGISTRATION_FEE) }))
      const original = getPendingStore().current()!
      const saved = loadRegistrationTerms(ACCOUNT)
      recordDepositAdmission(
        { ...original, ...(admitted ? {} : { sipaAddress: "0xother" }) },
        REGISTRATION_EARNED_DEPOSIT_TOTAL,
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
      else expect(h.detailPay?.total).toBe(PAID_TOTAL)
      expect(getPendingStore().current()).toEqual(original)
      expect(loadRegistrationTerms(ACCOUNT)).toEqual(saved)
    },
  )
})

describe("SecureNameNoticeCard — expired reservation", () => {
  it("says the reservation expired and leads to registering again", async () => {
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
    expect(container.textContent).toContain("@taga is free again")
    expect(container.textContent).toContain("Your reservation ended.")
    // The banner is the control now, so the whole card is the click target.
    expect(container.querySelector("button")?.getAttribute("aria-label")).toBe("Activate @taga")
    await act(async () => container.querySelector("button")!.click())
    expect(h.navigate).toHaveBeenCalledWith("/claim/taga")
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
