import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { depositTokenValuation, type AllowanceSnapshot } from "@obsidion/front-core"
import type { DepositTokenOption } from "../src/features/deposit/loadDepositFacts"
import type { AboutLimitsFacts } from "../src/features/limits/aboutLimitsView"

const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F"
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"

vi.mock("@obsidion/web-ds", () => ({
  GradientText: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  Icon: ({ name }: { name: string }) => <svg data-icon={name} />,
  TopNavIconButton: ({ ariaLabel, onClick }: { ariaLabel: string; onClick: () => void }) => (
    <button aria-label={ariaLabel} onClick={onClick} />
  ),
}))
vi.mock("../src/config/env", () => ({ getConfig: () => ({ network: "mainnet", l1ChainId: 1 }) }))
const tuple = vi.hoisted(() => ({ read: vi.fn() }))
vi.mock("../src/config/oxideTuple", () => ({ getOxideTuple: tuple.read }))
vi.mock("../src/features/deposit/loadDepositFacts", () => ({
  depositTokensFor: (): DepositTokenOption[] => [
    { symbol: "DAI", decimals: 18, icon: "" },
    { symbol: "USDC", address: USDC, decimals: 6, icon: "" },
  ],
}))
// Stands in for the deposit screen's address match so the test does not load that screen.
vi.mock("../src/features/deposit/DepositScreen", () => ({
  depositValuation: (token: DepositTokenOption, manifestToken: string, chainId: number) =>
    depositTokenValuation({
      chainId,
      portalToken: manifestToken,
      token: token.address ?? manifestToken,
    }),
}))
const allowance = vi.hoisted(() => ({
  snapshot: { status: "loading", scope: "s" } as unknown,
  refresh: vi.fn(),
}))
vi.mock("../src/features/allowance/useSponsoredAllowance", () => ({
  useSponsoredAllowance: () => ({ snapshot: allowance.snapshot, refresh: allowance.refresh }),
}))

const { AboutLimitsSheet, WalletAboutLimitsSheet } = await import(
  "../src/features/limits/AboutLimitsSheet"
)

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  tuple.read.mockReset()
  allowance.refresh.mockReset()
  allowance.snapshot = { status: "loading", scope: "s" }
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})

const facts: AboutLimitsFacts = {
  product: {
    deposit: { maximumUsd: "2500", basis: "sent-including-fees" },
    withdrawal: { maximumUsd: "2500", basis: "debited-including-fees" },
  },
  sponsorship: { state: "loading" },
}
const dialog = () => document.querySelector<HTMLDialogElement>('dialog[aria-label="About limits"]')
const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)

describe("AboutLimitsSheet", () => {
  it("opens as a named dialog holding the three sections", async () => {
    await act(async () => root.render(<AboutLimitsSheet facts={facts} onClose={vi.fn()} />))
    expect(dialog()?.open).toBe(true)
    expect(dialog()?.contains(byTestId("about-limits-sheet"))).toBe(true)
    expect(document.querySelectorAll('[data-testid="about-limits-sheet"] section')).toHaveLength(3)
    expect(dialog()?.textContent).toContain("About limits")
  })

  it("closes with Escape and with the Close button", async () => {
    const onClose = vi.fn()
    await act(async () => root.render(<AboutLimitsSheet facts={facts} onClose={onClose} />))
    await act(async () => {
      dialog()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    })
    expect(onClose).toHaveBeenCalledTimes(1)
    await act(async () =>
      dialog()!.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click(),
    )
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it("keeps Tab inside the sheet", async () => {
    const retry = vi.fn()
    await act(async () =>
      root.render(
        <AboutLimitsSheet
          facts={{ ...facts, sponsorship: { state: "unavailable" } }}
          onClose={vi.fn()}
          onRetrySponsorship={retry}
        />,
      ),
    )
    const close = dialog()!.querySelector<HTMLButtonElement>('[aria-label="Close"]')!
    const last = byTestId("about-limits-sponsorship-retry")!
    last.focus()
    await act(async () => {
      dialog()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }))
    })
    expect(document.activeElement).toBe(close)
  })
})

describe("WalletAboutLimitsSheet", () => {
  it("reads the allowance again on opening and shows the valuation matched by address", async () => {
    tuple.read.mockResolvedValue({ token: DAI })
    allowance.snapshot = {
      status: "ready",
      scope: "s",
      read: {
        fpcAddress: "0xfpc",
        railId: 1,
        allowance: {
          source: "legacy",
          subscribed: false,
          uses: 0,
          maxTx: 100,
          refillPeriod: 86_400,
        },
      },
      state: { kind: "not-subscribed", maxTx: 100, renews: true },
      observedAtMs: 0,
      refreshing: false,
    } satisfies AllowanceSnapshot
    await act(async () => root.render(<WalletAboutLimitsSheet onClose={vi.fn()} />))
    expect(allowance.refresh).toHaveBeenCalledTimes(1)
    expect(byTestId("about-limits-operation")?.textContent).toContain(
      "The limit counts 1 DAI or USDC as $1. This is a fixed rate, not a market price.",
    )
    expect(byTestId("about-limits-sponsorship")?.dataset.state).toBe("not-subscribed")
    // The live capacity source is not connected here: explanation only, no status or amounts.
    expect(byTestId("about-limits-capacity")?.dataset.state).toBe("general")
    expect(byTestId("about-limits-capacity-state")).toBeNull()
  })

  it("leaves the valuation out when the deposit token cannot be read", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    tuple.read.mockRejectedValue(new Error("manifest down"))
    await act(async () => root.render(<WalletAboutLimitsSheet onClose={vi.fn()} />))
    const operation = byTestId("about-limits-operation")!
    expect(operation.textContent).toContain("$2,500")
    expect(operation.textContent).not.toContain("as $1")
    expect(warn).toHaveBeenCalled()
  })

  it("retries a failed allowance read from the sheet", async () => {
    tuple.read.mockResolvedValue({ token: DAI })
    allowance.snapshot = { status: "unavailable", scope: "s", error: new Error("pxe") }
    await act(async () => root.render(<WalletAboutLimitsSheet onClose={vi.fn()} />))
    await act(async () => byTestId("about-limits-sponsorship-retry")!.click())
    expect(allowance.refresh).toHaveBeenCalledTimes(2)
  })
})
