/**
 * What the registration sheet asks for, and when it stops asking: the quoted deposit in its head
 * while the address is short, the address on its card with the live check under it, the
 * schedule's fee and balance rows in the drawer once each figure is read, and a row left out
 * where no read will bring one.
 */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { RegistrationKind } from "@obsidion/core/types"

const shown = vi.hoisted(() => vi.fn())
vi.mock("@obsidion/web-ds", () => ({
  Icon: () => null,
  GradientText: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  Spinner: () => null,
  PrimaryGradientButton: ({
    title,
    onClick,
    isDisabled,
    testId,
  }: {
    title: string
    onClick?: () => void
    isDisabled?: boolean
    testId?: string
  }) => (
    <button type="button" disabled={isDisabled} data-testid={testId} onClick={onClick}>
      {title}
    </button>
  ),
  TopNavIconButton: ({ onClick, ariaLabel }: { onClick?: () => void; ariaLabel?: string }) => (
    <button type="button" aria-label={ariaLabel} onClick={onClick} />
  ),
}))
vi.mock("uqr", () => ({
  // A blank 21-module code: the sheet draws it itself and stamps the value on the svg.
  encode: () => ({ size: 21, data: Array.from({ length: 21 }, () => Array(21).fill(false)) }),
}))
vi.mock("../src/features/onboarding/OnboardingCard", () => ({
  OnboardingCard: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}))
vi.mock("../src/features/onboarding/registrationFunnel", () => ({
  reportRegistrationDepositShown: shown,
}))
vi.mock("../src/features/onboarding/steps/DepositAddress", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/features/onboarding/steps/DepositAddress")>()),
  DepositPayBlock: ({ total, overLimit }: { total: bigint; overLimit?: string }) => (
    <div data-testid="pay-block" data-total={String(total)} data-over-limit={overLimit ?? ""} />
  ),
}))

// The sheet's own content is covered elsewhere; this suite checks which context the terms open it in.
vi.mock("../src/features/limits/AboutLimitsSheet", () => ({
  WalletAboutLimitsSheet: ({
    topic,
    account = true,
    capacity,
  }: {
    topic?: string
    account?: boolean
    capacity?: { kind: string }
  }) => (
    <div
      data-testid="about-limits-sheet"
      data-topic={topic}
      data-account={String(account)}
      data-capacity={capacity?.kind}
    />
  ),
}))

const { RegistrationSheet } = await import("../src/features/onboarding/RegistrationSheet")
const {
  DEPOSIT_TERMS_PENDING,
  formatDepositAmount,
  formatDepositDue,
  formatDepositSeen,
  swapAssetsLabel,
} = await import("../src/features/onboarding/steps/DepositTermsRows")
const { Network } = await import("@obsidion/core/types")
const { formatDateLabel, formatTimeLabel } = await import("@obsidion/front-core")

const dai = (n: number) => BigInt(Math.round(n * 100)) * 10n ** 16n
/** Figures are built from the formatters the sheet prices with, never from its sentences. */
const usd = (amount: bigint) => formatDepositAmount(amount, 18)
const due = (amount: bigint) => formatDepositDue(amount, 18)
const seen = (amount: bigint) => formatDepositSeen(amount, 18)
/** Staging's schedule under the asked deposit: a 14.5 floor, a 15 total. */
const address = `0x${"ab".repeat(20)}` as const
const payment = {
  chainLabel: "Sepolia",
  address,
  token: `0x${"cd".repeat(20)}` as `0x${string}`,
  chainId: 11155111,
  total: dai(15) as bigint | undefined,
  fee: dai(5) as bigint | undefined,
  sweepFee: dai(0.5) as bigint | undefined,
  fpcCut: dai(0.25) as bigint | undefined,
  floor: dai(14.5) as bigint | undefined,
  kind: "standard" as RegistrationKind,
  tokenSymbol: "DAI",
  network: Network.MAINNET,
  tokenDecimals: 18,
}

let container: HTMLDivElement
let root: Root

const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const termsValue = (id: string) => byTestId(`deposit-terms-${id}`)?.textContent ?? undefined
const payBlock = () => byTestId("pay-block")
const addressButton = () => byTestId("deposit-address") as HTMLButtonElement | null
const copyCta = () => byTestId("deposit-copy") as HTMLButtonElement | null
const balanceLine = () => byTestId("deposit-balance")?.textContent ?? ""
const head = () => container.querySelector(".ww-deposit-sheet__head")?.textContent ?? ""
const drawer = () => byTestId("address-limits")!
const openDrawer = () =>
  act(() => {
    const toggle = drawer().querySelector<HTMLButtonElement>(".ww-deposit-sheet__limits-head")!
    if (toggle.getAttribute("aria-expanded") !== "true") toggle.click()
  })
const settle = () => act(async () => new Promise((r) => setTimeout(r, 0)))

type Over = Partial<typeof payment> & {
  received?: bigint
  scheduleUnavailable?: boolean
  swapAssets?: string
  publishing?: boolean
  broadcasting?: boolean
  arrivalMinutes?: number
  check?: {
    lastCheckedAt?: number
    readError?: boolean
    busy: boolean
    onCheck: () => void
    action?: React.ReactNode
  }
}
const render = (over: Over, sheet: { reservedUntil?: number; note?: string } = {}) =>
  act(() => {
    root.render(
      <RegistrationSheet
        tag="taga"
        title="Get instant access"
        payment={{ ...payment, ...over }}
        {...sheet}
      />,
    )
  })

beforeEach(() => {
  shown.mockClear()
  Object.assign(navigator, { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } })
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
})

describe("the sheet asks the quoted deposit and settles on the floor", () => {
  it("quotes the ask in its head while nothing has arrived", async () => {
    await render({})
    expect(head()).toContain(`Send at least ${due(dai(15))} to claim @taga`)
    expect(container.textContent).not.toContain("14.5")
    expect(balanceLine()).toBe(`Balance at this address: ${seen(0n)}`)
  })

  it("keeps asking for the quoted figure while the deposit is short", async () => {
    await render({ received: dai(5) })
    expect(head()).toContain(`Send at least ${due(dai(15))} to claim @taga`)
    expect(balanceLine()).toBe(
      `${seen(dai(5))} of ${due(dai(15))} received · Send at least ${due(dai(10))} more`,
    )
  })

  it("takes a deposit that clears the floor without reaching the ask", async () => {
    await render({ received: dai(14.7), arrivalMinutes: 5 })
    expect(head()).toContain(`${seen(dai(14.7))} received`)
    expect(container.textContent).toContain("Confirming your name")
    expect(byTestId("deposit-arriving")?.textContent).toBe(`${seen(dai(14.7))} sent · ~5 min`)
    expect(container.textContent).toContain(
      "You can close this screen. We'll tell you when @taga is yours.",
    )
    expect(container.textContent).not.toContain("Send at least")
    expect(addressButton()).toBeNull()
  })

  it("asks the full total before any schedule read lands", async () => {
    await render({ fee: undefined, fpcCut: undefined, floor: undefined })
    expect(termsValue("total")).toBe(due(dai(15)))
    await openDrawer()
    // Every figure derived from the schedule waits for it rather than guessing.
    expect(termsValue("tag-price")).toBe(DEPOSIT_TERMS_PENDING)
    expect(termsValue("network-fee")).toBe(DEPOSIT_TERMS_PENDING)
    expect(termsValue("opening-balance")).toBe(DEPOSIT_TERMS_PENDING)
  })

  it("asks the total alone when no schedule is being read for it", async () => {
    await render({ fee: undefined, fpcCut: undefined, floor: undefined, scheduleUnavailable: true })
    expect(termsValue("total")).toBe(due(dai(15)))
    await openDrawer()
    // A row nothing will fill is left out, not held open on a placeholder.
    for (const row of ["tag-price", "network-fee", "opening-balance"]) {
      expect(termsValue(row)).toBeUndefined()
    }
    expect(container.textContent).not.toContain(DEPOSIT_TERMS_PENDING)
    expect(container.textContent).not.toContain("opening balance")
  })

  it("keeps the waiver visible with no schedule to price the rest", async () => {
    await render({
      fee: undefined,
      fpcCut: undefined,
      floor: undefined,
      kind: "earned_tag",
      scheduleUnavailable: true,
    })
    await openDrawer()
    expect(termsValue("tag-price")).toBe("Waived")
    expect(termsValue("network-fee")).toBeUndefined()
    expect(termsValue("opening-balance")).toBeUndefined()
    expect(termsValue("waiver")).toBe("The tag is free.")
  })

  describe("what a free schedule waives, from the figures", () => {
    // A free schedule's fee is the relayer's sweep fee alone.
    const earned = {
      kind: "earned_tag" as RegistrationKind,
      fee: dai(0.5),
      sweepFee: dai(0.5),
      fpcCut: dai(0.1),
      total: dai(5),
    }

    it("waives the tag and folds the sweep fee into the network fee", async () => {
      await render({ ...earned })
      await openDrawer()
      expect(termsValue("tag-price")).toBe("Waived")
      expect(termsValue("network-fee")).toBe(usd(dai(0.6)))
      expect(termsValue("opening-balance")).toBe(usd(dai(4.4)))
      expect(termsValue("waiver")).toBe(`The tag is free, and ${usd(dai(0.6))} is network funding.`)
    })

    it("keeps the tag waived however the deployment prices the sweep", async () => {
      await render({ ...earned, fee: dai(1), sweepFee: dai(1) })
      await openDrawer()
      expect(termsValue("tag-price")).toBe("Waived")
      expect(termsValue("network-fee")).toBe(usd(dai(1.1)))
      expect(termsValue("opening-balance")).toBe(usd(dai(3.9)))
    })

    it("holds each figure open until its own read lands, the waiver already certain", async () => {
      await render({ ...earned, fee: undefined })
      await openDrawer()
      expect(termsValue("tag-price")).toBe("Waived")
      expect(termsValue("network-fee")).toBe(usd(dai(0.6)))
      expect(termsValue("opening-balance")).toBe(DEPOSIT_TERMS_PENDING)
      await render({ ...earned, sweepFee: undefined })
      expect(termsValue("network-fee")).toBe(DEPOSIT_TERMS_PENDING)
      expect(termsValue("waiver")).toBe("The tag is free.")
    })
  })

  it("prices the tag above the sweep fee on a standard schedule, the network's share in one row", async () => {
    await render({ fee: dai(4.9), sweepFee: dai(0.5), fpcCut: dai(0.1), total: dai(15) })
    await openDrawer()
    expect(termsValue("tag-price")).toBe(usd(dai(4.4)))
    expect(termsValue("network-fee")).toBe(usd(dai(0.6)))
    expect(container.querySelectorAll('[data-testid^="deposit-terms-network"]').length).toBe(1)
    expect(termsValue("opening-balance")).toBe(usd(dai(10)))
    expect(termsValue("waiver")).toBeUndefined()
  })

  it("quotes the same network fee on a free and a paid schedule", async () => {
    await render({ fee: dai(4.9), sweepFee: dai(0.5), fpcCut: dai(0.1), total: dai(15) })
    await openDrawer()
    const paid = termsValue("network-fee")
    await render({
      kind: "earned_tag",
      fee: dai(0.5),
      sweepFee: dai(0.5),
      fpcCut: dai(0.1),
      total: dai(5),
    })
    expect(termsValue("network-fee")).toBe(paid)
  })

  it("withholds the balance while only the funding cut is missing", async () => {
    await render({ fpcCut: undefined })
    await openDrawer()
    expect(termsValue("tag-price")).toBe(usd(dai(4.5)))
    expect(termsValue("network-fee")).toBe(DEPOSIT_TERMS_PENDING)
    expect(termsValue("opening-balance")).toBe(DEPOSIT_TERMS_PENDING)
  })

  it("nets the balance off the fee and the funding cut once both are read", async () => {
    await render({})
    await openDrawer()
    expect(termsValue("opening-balance")).toBe(usd(dai(9.75)))
  })

  it("encodes the quoted total in the pay block, and the shortfall once part has arrived", async () => {
    await render({})
    expect(payBlock()?.getAttribute("data-total")).toBe(String(dai(15)))
    await render({ received: dai(5) })
    expect(payBlock()?.getAttribute("data-total")).toBe(String(dai(10)))
  })

  it("asks for nothing while the total is unsettled: no figure shown, none to pay", async () => {
    await render({ total: undefined, floor: undefined })
    expect(head()).toContain("Claim @taga")
    expect(head()).toContain("Confirming your deposit amount.")
    expect(head()).not.toContain("Send at least")
    expect(termsValue("total")).toBe(DEPOSIT_TERMS_PENDING)
    expect(payBlock()).toBeNull()
  })

  it("names a part-paid deposit while the total is still unsettled", async () => {
    // An earned tag's total waits on the portal cut. What is already at the address is named
    // meanwhile, so a short deposit is not met with silence.
    await render({
      kind: "earned_tag",
      total: undefined,
      fee: undefined,
      fpcCut: undefined,
      floor: undefined,
      received: dai(4),
    })
    expect(balanceLine()).toBe(`Balance at this address: ${seen(dai(4))}`)
    await openDrawer()
    expect(termsValue("waiver")).toBe("The tag is free.")
    expect(payBlock()).toBeNull()
  })

  it("keeps asking rather than reporting a deposit against an unknown floor", async () => {
    await render({ floor: undefined, received: dai(14.7) })
    expect(container.textContent).not.toContain("Confirming your name")
    expect(balanceLine()).toContain(`${seen(dai(14.7))} of ${due(dai(15))} received`)
  })

  it("acknowledges the whole ask while the floor is still unread", async () => {
    // The ask is priced above any floor it could be weighed against, so a deposit at it is covered
    // whatever the read says. Nothing is left to pay.
    await render({ floor: undefined, received: dai(15) })
    expect(head()).toContain(`${seen(dai(15))} received`)
    expect(container.textContent).toContain("Confirming your name")
    expect(container.textContent).not.toContain("Send")
    expect(payBlock()).toBeNull()
  })

  it("names what to send and where, right under the ask", async () => {
    await render({})
    expect(head()).toContain(
      "Send DAI, USDC or USDT on Sepolia to the address below. Other tokens or networks can't be recovered.",
    )
    expect(container.querySelector(".ww-deposit-sheet__pill")?.textContent).toBe("NetworkSepolia")
    // The code encodes a transfer of the settlement token to the address, with no amount.
    const uri = container.querySelector("[aria-label='Deposit address QR code'] svg")!
    expect(uri.getAttribute("data-uri")).toMatch(
      new RegExp(`^ethereum:0x[0-9a-fA-F]{40}@11155111/transfer\\?address=${address}$`),
    )
  })

  it("adds a line about the arrival for a deposit sent in another stablecoin", async () => {
    await render({})
    await openDrawer()
    expect(termsValue("arrival-note")).toBeUndefined()
    await render({ tokenSymbol: "USDC" })
    expect(termsValue("arrival-note")).toBe("Your opening balance is set when your USDC arrives.")
  })

  it("carries the caller's note under the head", async () => {
    await render({}, { note: "@taga is taking longer than usual." })
    expect(container.querySelector(".ww-reg-sheet__note")?.textContent).toBe(
      "@taga is taking longer than usual.",
    )
  })
})

describe("the address on its card", () => {
  it("warns once about unconfirmed capacity, then copies on press and says so", async () => {
    await render({})
    const button = addressButton()!
    expect(button.title).toBe(address)
    expect(button.disabled).toBe(false)
    expect(copyCta()!.textContent).toBe("Copy address")
    expect(shown).toHaveBeenCalledTimes(1)
    expect(shown).toHaveBeenCalledWith(address, "standard")
    // Nothing recorded confirms the address's capacity, so the first press warns before it copies.
    await act(async () => button.click())
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled()
    expect(container.textContent).toContain("Network capacity for this address isn't confirmed.")
    await act(async () =>
      [...container.querySelectorAll("button")].find((b) => b.textContent === "Got it!")!.click(),
    )
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(address)
    expect(button.getAttribute("aria-label")).toBe("Address copied")
    expect(copyCta()!.textContent).toBe("Address copied!")
  })

  it("holds copy while the ask is over the limit, the address still on screen", async () => {
    await render({ total: dai(2500) + 1n, floor: dai(2500) })
    const button = addressButton()!
    expect(button.title).toBe(address)
    expect(button.disabled).toBe(true)
    expect(copyCta()!.disabled).toBe(true)
    await act(async () => button.click())
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled()
    expect(byTestId("registration-over-limit")?.textContent).toContain("over the $2,500 limit")
  })

  it("rings the coin and shows the address with its broadcast status while it is published", async () => {
    await render({ publishing: true })
    expect(container.querySelector(".ww-deposit-sheet__coin-spin")).not.toBeNull()
    expect(head()).toContain("Getting your fresh deposit address ready.")
    // Safe to fund now: the ledger publishes it, and funds wait at the address until then.
    expect(addressButton()).not.toBeNull()
    expect(byTestId("registration-address-publishing")).not.toBeNull()
    await render({ publishing: true, broadcasting: true })
    expect(head()).toContain("Publishing your deposit address…")
    await render({})
    expect(container.querySelector(".ww-deposit-sheet__coin-spin")).toBeNull()
    expect(byTestId("registration-address-publishing")).toBeNull()
    expect(addressButton()).not.toBeNull()
  })
})

describe("the waiting block under the address", () => {
  it("names the balance and the last check, and reads again on the pill", async () => {
    vi.useFakeTimers()
    const onCheck = vi.fn()
    await render({ check: { lastCheckedAt: Date.now() - 3_000, busy: false, onCheck } })
    expect(container.textContent).toContain("Waiting for deposit")
    expect(balanceLine()).toBe(`Balance at this address: ${seen(0n)} · Last checked 3s ago`)
    const pill = byTestId("deposit-check-again") as HTMLButtonElement
    expect(pill.disabled).toBe(false)
    await act(async () => pill.click())
    expect(onCheck).toHaveBeenCalledTimes(1)
    expect(pill.disabled).toBe(true)
    // Spins for a beat, says Checked for another, then offers the next press.
    await act(async () => void (await vi.advanceTimersByTimeAsync(800)))
    expect(pill.disabled).toBe(false)
    expect(pill.textContent).toBe("Checked")
    await act(async () => void (await vi.advanceTimersByTimeAsync(1_600)))
    expect(pill.textContent).toBe("Check again")
  })

  it("says the address couldn't be checked after a failed read, with the pill still on", async () => {
    const onCheck = vi.fn()
    await render({ check: { readError: true, busy: false, onCheck } })
    expect(container.textContent).toContain("Waiting for deposit")
    expect(balanceLine()).toBe("Couldn't check this address. Check your connection and try again.")
    expect((byTestId("deposit-check-again") as HTMLButtonElement).disabled).toBe(false)
  })

  it("holds the pill while the check runs and seats the caller's action beside it", async () => {
    await render({
      check: { busy: true, onCheck: vi.fn(), action: <button type="button">Retry</button> },
    })
    expect((byTestId("deposit-check-again") as HTMLButtonElement).disabled).toBe(true)
    const actions = container.querySelector(".ww-deposit-sheet__live-actions")!
    expect(actions.textContent).toContain("Retry")
  })

  it("watches without a pill where the surface has no check of its own", async () => {
    await render({ received: dai(5) })
    expect(container.textContent).toContain("Waiting for deposit")
    expect(byTestId("deposit-check-again")).toBeNull()
    expect(balanceLine()).toContain(`Send at least ${due(dai(10))} more`)
  })
})

describe("the limits drawer", () => {
  it("sums the ask on its closed face and opens on the rows", async () => {
    await render({ arrivalMinutes: 5 }, { reservedUntil: 4102444800_000 })
    expect(drawer().textContent).toContain(`Send at least ${due(dai(15))}`)
    expect(termsValue("tag-price")).toBeUndefined()
    await openDrawer()
    await settle()
    expect(termsValue("tag-price")).toBe(usd(dai(4.5)))
    expect(termsValue("network-fee")).toBe(usd(dai(0.75)))
    expect(termsValue("opening-balance")).toBe(usd(dai(9.75)))
    expect(termsValue("arrival")).toBe("~5 minutes")
    expect(termsValue("reserved-until")).toBe(
      `${formatDateLabel(4102444800_000)}, ${formatTimeLabel(4102444800_000)}`,
    )
    // Nothing recorded proves the address's portal, so its capacity cannot be read.
    expect(byTestId("deposit-limit-now")?.textContent).toBe("Could not check")
    expect(byTestId("funding-capacity-retry")?.textContent).toBe("Check again")
  })

  it("gives the arrival a loose figure until the chain's timing is read", async () => {
    await render({})
    await openDrawer()
    expect(termsValue("arrival")).toBe("A few minutes")
    expect(termsValue("reserved-until")).toBeUndefined()
  })

  it("reads no capacity before the address exists", async () => {
    await render({ address: undefined, token: undefined, chainId: undefined })
    await openDrawer()
    expect(byTestId("deposit-limit-now")).toBeNull()
    expect(addressButton()).toBeNull()
    expect(container.textContent).not.toContain("Waiting for deposit")
  })
})

describe("the sheet's per-deposit limit", () => {
  const overLimit = () => payBlock()?.getAttribute("data-over-limit")

  it("states the limit on one line, with its details a tap away", async () => {
    await render({})
    await openDrawer()
    const line = byTestId("deposit-terms-maximum")!
    expect(line.textContent).toBe("Deposit limit: $2,500 incl. fees")
    const info = line.querySelector('[data-testid="about-limits-link"]')!
    expect(info.getAttribute("aria-label")).toBe("About the deposit limit")
  })

  const openLimit = () =>
    act(() =>
      container
        .querySelector<HTMLButtonElement>(
          '[data-testid="deposit-terms-maximum"] [data-testid="about-limits-link"]',
        )!
        .click(),
    )
  const sheet = () => byTestId("about-limits-sheet")

  it("states the limit before the address exists, and explains it without an account", async () => {
    await render({ address: undefined, token: undefined, chainId: undefined })
    await openDrawer()
    expect(byTestId("deposit-terms-maximum")?.textContent).toBe("Deposit limit: $2,500 incl. fees")
    await openLimit()
    // No claim yet: no account to read an allowance for, and the address will come from the active
    // deployment.
    expect(sheet()?.dataset).toMatchObject({ topic: "limit", account: "false", capacity: "active" })
  })

  it("explains the limit on the address's own bucket once the address exists", async () => {
    await render({})
    await openDrawer()
    await openLimit()
    expect(sheet()?.dataset.account).toBe("true")
    expect(sheet()?.dataset.capacity).not.toBe("active")
  })

  it("offers an ask of exactly $2,500", async () => {
    await render({ total: dai(2500) })
    expect(addressButton()!.disabled).toBe(false)
    expect(overLimit()).toBe("")
  })

  it("holds copy and payment for an ask over $2,500, the whole ask counted", async () => {
    // Part has arrived, so the pay block asks only the rest; the limit still counts the whole ask.
    await render({ total: dai(2500) + 1n, floor: dai(2500), received: dai(1000) })
    expect(addressButton()!.disabled).toBe(true)
    expect(overLimit()).toBe("public")
    expect(payBlock()?.getAttribute("data-total")).toBe(String(dai(1500) + 1n))
  })
})

describe("an opening balance for a deposit that may be swapped", () => {
  const note = () => termsValue("swap-note")

  it("names the swapped tokens on mainnet and none elsewhere", () => {
    expect(swapAssetsLabel(Network.MAINNET)).toBe("USDC or USDT")
    expect(swapAssetsLabel(Network.TESTNET)).toBeUndefined()
  })

  it("states the balance only for the settlement token, never 1:1 for a swapped one", async () => {
    await render({ swapAssets: "USDC or USDT" })
    await openDrawer()
    expect(note()).toBe(
      "The opening balance assumes you send DAI. USDC or USDT is swapped to DAI at the market rate, so the balance can differ.",
    )
    expect(termsValue("opening-balance")).toBe(usd(dai(9.75)))
  })

  it("adds nothing where no token is swapped", async () => {
    await render({})
    await openDrawer()
    expect(note()).toBeUndefined()
  })
})
