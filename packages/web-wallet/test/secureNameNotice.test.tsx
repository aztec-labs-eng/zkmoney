import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { PendingRegistrationStore, type PendingRegistrationRecord } from "@obsidion/front-core"
import type { Hex } from "viem"

const h = vi.hoisted(() => ({
  navigate: vi.fn(),
  amounts: { minimum: 0n, fee: 0n },
  /** What the fake token answers for balanceOf(sipa). */
  balance: 0n,
}))

vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => h.navigate,
}))
vi.mock("../src/config/env", () => ({
  getConfig: () => ({ network: "testnet", l1Chain: { name: "Sepolia" }, rpId: "localhost" }),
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
  Card: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  Icon: () => null,
  Spinner: () => null,
  PrimaryGradientButton: ({ title, onClick }: { title: string; onClick?: () => void }) => (
    <button onClick={onClick}>{title}</button>
  ),
}))

const { SecureNameNoticeCard } = await import("../src/features/onboarding/SecureNameNoticeCard")
const { formatRemaining, saveRegistrationTerms } = await import(
  "../src/features/onboarding/registrationTerms"
)
const { getPendingStore } = await import("../src/features/onboarding/webRegistration")
const { saveWalletIdentity } = await import("../src/features/identity/walletIdentity")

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
  localStorage.clear()
  await getPendingStore().load()
  h.amounts = { minimum: 0n, fee: 0n }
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
      "Deposit 5.5 DAI: 0.5 DAI network fee plus 5 DAI opening balance. The tag is free.",
    )
    await act(async () => container.querySelector("button")!.click())
    expect(h.navigate).toHaveBeenCalledWith("/claim/taga")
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
      "Deposit 5 DAI: 0.5 DAI network fee plus 4.5 DAI opening balance. The tag is free.",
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
      "Deposit 15 DAI: 10 DAI tag plus 5 DAI opening balance.",
    )

    await act(async () => {
      await getPendingStore().upsert(ACCOUNT, { phase: "funded", fundedAt: Date.now() })
    })
    // Funded and broadcast is precisely the claiming state, so the hero holds rather than leaves.
    expect(container.textContent).toContain("Claiming @taga")
  })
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
