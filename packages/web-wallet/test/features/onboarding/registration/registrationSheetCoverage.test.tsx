/** Guards: before the claim, the sheet prices the whole ask and waits for every figure it reads. */
import React, { act } from "react"
import type { Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { RegistrationKind } from "@zkmoney/core/types"
import { closeTestSession, pageRoot } from "../../../support/page"

vi.mock("@zkmoney/design-system", () => ({
  Icon: () => null,
  ConfirmationSheetDetailRow: ({ label, value }: { label: string; value: React.ReactNode }) => (
    <div>
      {label}:{value}
    </div>
  ),
}))
vi.mock("../../../../src/ui/onboarding/OnboardingCard", () => ({
  OnboardingCard: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}))
// The mainnet table: DAI settles, USDC and USDT are swapped into it. `usdcFee`: a table whose fee token is USDC.
const table = vi.hoisted(() => ({ usdcFee: false }))
vi.mock("../../../../../front-core/src/engine/deposits/depositTokens", async (importOriginal) => {
  const { mainnetTokens, mockLoadDepositFacts, usdcFeeTokens } = await import(
    "../../../support/depositTokens"
  )
  return mockLoadDepositFacts(importOriginal, () =>
    table.usdcFee ? usdcFeeTokens() : mainnetTokens(),
  )
})

vi.mock("../../../../../wallet-features/src/flows/token/useTxAmountCap", () => ({
  useTxAmountCap: () => 10_000n * 10n ** 18n,
  useRowTxAmountCap: () => 10_000n * 10n ** 18n,
}))

const { RegistrationSheet } = await import(
  "../../../../src/ui/onboarding/RegistrationSheet/RegistrationSheet"
)
const { DEPOSIT_TERMS_PENDING } = await import(
  "../../../../src/ui/deposit/DepositTermsRows/DepositTermsRows"
)
const { formatDepositDue } = await import("@zkmoney/wallet-features/registration/depositAmounts")
const { openTestSession } = await import("../../../support/session")
beforeEach(() => void openTestSession())
afterEach(closeTestSession)

const dai = (n: number) => BigInt(Math.round(n * 100)) * 10n ** 16n
/** Figures are built from the formatters the sheet prices with, never from its sentences. */
const due = (amount: bigint) => formatDepositDue(amount, 18)
/** A standard schedule: a 15 total. */
const payment = {
  chainLabel: "Sepolia",
  total: dai(15) as bigint | undefined,
  fee: dai(5) as bigint | undefined,
  sweepFee: dai(0.5) as bigint | undefined,
  kind: "standard" as RegistrationKind,
  tokenSymbol: "DAI",
  tokenDecimals: 18,
}

let container: HTMLDivElement
let root: Root

const termsValue = (id: string) =>
  container.querySelector(`[data-testid="deposit-terms-${id}"]`)?.textContent ?? undefined

const render = (over: Partial<typeof payment>) =>
  act(() => {
    root.render(
      <RegistrationSheet
        tag="taga"
        title="Get instant access"
        now={0}
        payment={{ ...payment, ...over }}
      />,
    )
  })

beforeEach(() => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = pageRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  table.usdcFee = false
})

describe("the sheet asks the quoted deposit", () => {
  it("asks the full total before any chain read lands", async () => {
    await render({ fee: undefined, sweepFee: undefined })
    expect(termsValue("total")).toBe(due(dai(15)))
    // Every figure derived from the reads waits for them rather than guessing.
    expect(termsValue("tag-price")).toBe(DEPOSIT_TERMS_PENDING)
    expect(termsValue("network-funding")).toBe(DEPOSIT_TERMS_PENDING)
    expect(termsValue("opening-balance")).toBe(DEPOSIT_TERMS_PENDING)
  })

  it("names no figure while the total is unsettled", async () => {
    await render({ total: undefined })
    expect(termsValue("total")).toBe(DEPOSIT_TERMS_PENDING)
  })
})

describe("a table whose fee token is USDC", () => {
  it("asks for USDC, with no swap line and no DAI", async () => {
    table.usdcFee = true
    await render({ tokenSymbol: "USDC" })
    const funding = container.querySelector('[data-testid="registration-sheet-funding"]')
    expect(funding?.textContent).toContain("USDC")
    expect(container.querySelectorAll('[data-testid="registration-swap-warning"]').length).toBe(0)
    expect(container.textContent).not.toContain("DAI")
  })
})
