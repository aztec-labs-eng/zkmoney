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
    h.amounts = { minimum: 5n * 10n ** 18n, fee: 10n * 10n ** 18n }
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
    saveRegistrationTerms({
      account: ACCOUNT,
      tag: "taga",
      deadline: Math.floor((Date.now() + 3 * DAY) / 1000),
      fee: String(5n * 10n ** 17n),
      minDeposit: String(5n * 10n ** 18n),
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
      "Deposit $5.50: $0.50 network fee plus $5.00 opening balance. The tag is free.",
    )
    await act(async () => container.querySelector("button")!.click())
    expect(h.navigate).toHaveBeenCalledWith("/claim/taga")
  })

  it("spins once the deposit is detected, instead of asking for it again", async () => {
    h.amounts = { minimum: 5n * 10n ** 18n, fee: 10n * 10n ** 18n }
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
    expect(container.textContent).not.toContain("Deposit $15.00")
  })

  it("a signed waived quote still totals its relay fee", async () => {
    h.amounts = { minimum: 5n * 10n ** 18n, fee: 10n * 10n ** 18n }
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
    expect(container.textContent).toContain(
      "Deposit $5.00: $0.50 network fee plus $4.50 opening balance. The tag is free.",
    )
  })

  it("quotes the tag fee when nothing is waived, and goes away once the deposit is seen", async () => {
    h.amounts = { minimum: 5n * 10n ** 18n, fee: 10n * 10n ** 18n }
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
      "Deposit $15.00: $10.00 tag plus $5.00 opening balance.",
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
        expect(container.textContent).toContain("Deposit $15.00")
      }
      await act(async () => {
        recordDepositAdmission(original, 5n * 10n ** 18n)
      })
      if (state !== "mounted") await render()
      expect(container.textContent).toContain("Registration needs recovery")
      expect(container.textContent).toContain("Recover the old deposit")
      expect(container.textContent).not.toContain("Deposit $15.00")
      expect(container.textContent).not.toContain("is free again")
      await act(async () => container.querySelector("button")!.click())
      expect(h.navigate).toHaveBeenCalledWith("/claim/taga?recovery=1")
      expect(getPendingStore().current()).toEqual(original)
      expect(loadRegistrationTerms(ACCOUNT)).toEqual(terms)
    },
  )

  it("asks for the deposit again once a refunded registration resumes under the corrected quote", async () => {
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
    h.amounts = { minimum: 5n * 10n ** 18n, fee: 10n * 10n ** 18n }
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
    // The legacy 0.5 + 5 quote still owes its restart.
    saveRegistrationTerms({ ...terms, minDeposit: "5000000000000000000" })
    await render()
    await settleReads()
    expect(container.textContent).toContain("Registration needs recovery")
    expect(container.textContent).toContain("The old deposit was recovered")
    // Resumed under the corrected quote: the refund is history and the address wants its deposit.
    await act(async () => {
      saveRegistrationTerms({ ...terms, minDeposit: "4500000000000000000" })
    })
    await settleReads()
    expect(container.textContent).toContain(
      "Deposit $5.00: $0.50 network fee plus $4.50 opening balance. The tag is free.",
    )
    expect(container.textContent).not.toContain("Do not send another deposit")
  })

  it("does not use another deposit address's receipt", async () => {
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
    h.amounts = { minimum: 5n * 10n ** 18n, fee: 10n * 10n ** 18n }
    await getPendingStore().upsert(ACCOUNT, {}, record())
    recordDepositAdmission(
      { ...getPendingStore().current()!, sipaAddress: "0xother" },
      5n * 10n ** 18n,
    )
    await render()
    await settleReads()
    expect(container.textContent).toContain("Deposit $15.00")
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
      else expect(h.detailPay?.total).toBe(15n * 10n ** 18n)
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
      h.amounts = { minimum: 5n * 10n ** 18n, fee: 10n * 10n ** 18n }
      saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
      liveTerms()
      await getPendingStore().upsert(ACCOUNT, {}, record({ broadcast: false, ...over }))
      const onActivate = vi.fn()
      await renderHome(onActivate)
      await settleReads()
      const text = container.textContent!
      expect(text).toContain("Activate account")
      expect(text).toContain("Reserved until")
      expect(text).toContain("Your deposit address was not published. Check on it to try again.")
      expect(text).not.toContain("Deposit $15.00")
      await act(async () => container.querySelector("button")!.click())
      expect(onActivate).not.toHaveBeenCalled()
      expect(h.navigate).toHaveBeenCalledWith("/claim/taga")
    },
  )

  it.each([
    ["published", { broadcast: true }],
    ["still being re-sent in the background", { broadcast: false, retries: 1 }],
  ])("a registration %s opens the payment sheet", async (_, over) => {
    h.amounts = { minimum: 5n * 10n ** 18n, fee: 10n * 10n ** 18n }
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
    liveTerms()
    await getPendingStore().upsert(ACCOUNT, {}, record(over))
    const onActivate = vi.fn()
    await renderHome(onActivate)
    await settleReads()
    expect(container.textContent).toContain(
      "Deposit $15.00: $10.00 tag plus $5.00 opening balance.",
    )
    expect(container.textContent).not.toContain("was not published")
    await act(async () => container.querySelector("button")!.click())
    expect(onActivate).toHaveBeenCalledTimes(1)
    expect(h.navigate).not.toHaveBeenCalled()
  })

  it("an unpublished registration whose reservation ended is free again first", async () => {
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
    expect(container.textContent).toContain("@taga is free again")
    expect(container.textContent).not.toContain("was not published")
    await act(async () => container.querySelector("button")!.click())
    expect(onActivate).not.toHaveBeenCalled()
    expect(h.navigate).toHaveBeenCalledWith("/claim/taga")
  })
})

describe("SecureNameNoticeCard — swept deposit", () => {
  const SWEEP = `0x${"33".repeat(32)}` as Hex
  const paidName = (deadline = Math.floor((Date.now() + DAY) / 1000)) => {
    h.amounts = { minimum: 5n * 10n ** 18n, fee: 10n * 10n ** 18n }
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
    expect(container.textContent).not.toContain("Deposit $15.00")
  }

  it.each(["reopened", "already mounted"])(
    "a sweep recorded before the registry confirms it is reported, not priced again (%s)",
    async (when) => {
      paidName()
      await getPendingStore().upsert(ACCOUNT, {}, record())
      if (when === "already mounted") {
        await render()
        await settleReads()
        expect(container.textContent).toContain("Deposit $15.00")
      }
      await act(async () => {
        await getPendingStore().upsert(ACCOUNT, { sweptAt: Date.now(), sweepTxHash: SWEEP })
      })
      if (when === "reopened") await render()
      await settleReads()
      expectReported()
    },
  )

  it("a swept deposit is neither free again nor unpublished, and still opens the sheet", async () => {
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
    expect(container.textContent).not.toContain("free again")
    expect(container.textContent).not.toContain("was not published")
    await act(async () => container.querySelector("button")!.click())
    expect(onActivate).toHaveBeenCalledTimes(1)
    expect(h.navigate).not.toHaveBeenCalled()
  })
})

describe("SecureNameNoticeCard — required amount", () => {
  it("a signed total that is not a whole cent is asked for rounded up", async () => {
    h.amounts = { minimum: 5n * 10n ** 18n, fee: 10n * 10n ** 18n }
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
    saveRegistrationTerms({
      account: ACCOUNT,
      tag: "taga",
      deadline: Math.floor((Date.now() + DAY) / 1000),
      fee: String(10n * 10n ** 18n),
      minDeposit: "5004000000000000000",
      feeWaived: false,
    })
    await getPendingStore().upsert(ACCOUNT, {}, record())
    await render()
    await settleReads()
    expect(container.textContent).toContain(
      "Deposit $15.01: $10.00 tag plus $5.00 opening balance.",
    )
  })
})
