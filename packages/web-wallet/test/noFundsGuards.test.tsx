/**
 * The two "no funds" guards: an unpaid deposit address never surfaces as a pending activity row,
 * and a paylink for more than the balance can't be started (both fail-open while the balance is
 * still unknown — the balance loads after mount, and a false block is worse than a late one).
 */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { SIPADepositRecord } from "@obsidion/front-core"
import { isUnfundedSipaDeposit } from "../src/ui/screens/activityView"

const record = (patch: Partial<SIPADepositRecord>): SIPADepositRecord =>
  ({
    sipaAddress: "0xdead",
    recipientL2Address: "0xaa",
    messageSecret: "0x1",
    recipientHash: "0x2",
    recoveryAddress: "0x3",
    l1ChainId: 11155111,
    amount: "0",
    tokenSymbol: "BOLD",
    phase: "broadcast",
    startTime: 1,
    ...patch,
  } as SIPADepositRecord)

describe("isUnfundedSipaDeposit", () => {
  it("hides a broadcast address nobody paid", () => {
    expect(isUnfundedSipaDeposit(record({}))).toBe(true)
    expect(isUnfundedSipaDeposit(record({ phase: "resolved" }))).toBe(true)
  })

  it("shows anything with evidence funds arrived", () => {
    expect(isUnfundedSipaDeposit(record({ amount: "5" }))).toBe(false)
    expect(isUnfundedSipaDeposit(record({ phase: "sweeping" }))).toBe(false)
    expect(isUnfundedSipaDeposit(record({ phase: "claimed", amount: "5" }))).toBe(false)
    // A sweep landed but the claim keeps failing: the phase never advances, and hiding it would
    // hide real money sitting on L1.
    expect(isUnfundedSipaDeposit(record({ sweepTxHash: "0xfeed" as `0x${string}` }))).toBe(false)
    expect(isUnfundedSipaDeposit(record({ inboxIndex: "7" }))).toBe(false)
  })
})

const balance = { boldAsset: null as { balance: number } | null, boldBalance: "0.00" }
let assetsLoaded = true

vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => vi.fn(),
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useAccountContext: () => ({ obsidionAccount: {} }),
  useAssetContext: () => ({ tokenService: {}, teeSigner: {} }),
  useAztecContext: () => ({ obsidionWallet: {} }),
  useContractServiceContext: () => ({ contractService: {} }),
  useBalance: () => ({ ...balance, assetsLoaded }),
}))
vi.mock("../src/features/paylink/sponsoredPaylink", () => ({ createSponsoredLink: vi.fn() }))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
// The DS drags in liquid-glass optics jsdom can't render; this test is about the CTA gate.
vi.mock("@obsidion/web-ds", () => ({
  AmountChipRow: () => null,
  Card: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  ConfirmationSheetDetailRow: () => null,
  DoubleCheckIcon: () => null,
  GlassRowCard: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  Icon: () => null,
  PrimaryGradientButton: ({ title, isDisabled }: { title: string; isDisabled?: boolean }) => (
    <button disabled={isDisabled}>{title}</button>
  ),
  ScreenNavBar: () => null,
  TextField: ({ error, onChange }: { error?: string; onChange: (v: string) => void }) => (
    <>
      <input onChange={(e) => onChange(e.target.value)} />
      {error && <span>{error}</span>}
    </>
  ),
}))

const { NewLinkScreen } = await import("../src/features/paylink/NewLinkScreen")

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

describe("NewLinkScreen — overspend gate", () => {
  let container: HTMLDivElement
  let root: Root

  const cta = () => container.querySelector("button") as HTMLButtonElement
  // React's value tracker swallows a plain `input.value = x`; go through the native setter so the
  // synthetic onChange actually fires.
  const type = (value: string) =>
    act(async () => {
      const input = container.querySelector("input") as HTMLInputElement
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })

  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    assetsLoaded = true
    balance.boldAsset = null
    balance.boldBalance = "0.00"
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root.render(
        <MemoryRouter>
          <NewLinkScreen />
        </MemoryRouter>,
      )
    })
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("blocks an empty account — the balance is known to be $0", async () => {
    await type("5")
    expect(cta().disabled).toBe(true)
    expect(container.textContent).toContain("Not enough funds")
  })

  it("blocks more than the balance, allows up to it", async () => {
    balance.boldAsset = { balance: 10 }
    balance.boldBalance = "10.00"
    await type("25")
    expect(cta().disabled).toBe(true)
    await type("10")
    expect(cta().disabled).toBe(false)
    expect(container.textContent).not.toContain("Not enough funds")
  })

  it("stays open while the balance is still loading", async () => {
    assetsLoaded = false
    await type("25")
    expect(cta().disabled).toBe(false)
  })
})
