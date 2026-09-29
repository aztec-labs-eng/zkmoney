// @vitest-environment jsdom
//
// Home's wallet-card hero while the name waits for its deposit: a standard registration is asked
// to buy the tag, an earned one only to activate, and both open the activation sheet.
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { PendingRegistrationRecord } from "@obsidion/front-core"
import type { RegistrationAsk } from "../src/features/onboarding/useRegistrationAsk"

const dai = (n: number) => BigInt(Math.round(n * 100)) * 10n ** 16n

const h = vi.hoisted(() => ({ ask: {} as Record<string, unknown> }))
vi.mock("../src/config/env", () => ({ getConfig: () => ({ network: "mainnet" }) }))
vi.mock("../src/features/onboarding/useRegistrationAsk", () => ({
  useRegistrationAsk: () => h.ask,
}))
vi.mock("../src/features/deposit/loadDepositFacts", () => ({
  depositTokensFor: () => [
    { symbol: "DAI", decimals: 18, icon: "dai.svg" },
    { symbol: "USDC", decimals: 6, icon: "usdc.svg" },
    { symbol: "USDT", decimals: 6, icon: "usdt.svg" },
  ],
}))
vi.mock("@obsidion/web-ds", () => ({
  PrimaryGradientButton: ({
    title,
    onClick,
    testId,
  }: {
    title: string
    onClick: () => void
    testId?: string
  }) => (
    <button data-testid={testId} onClick={onClick}>
      {title}
    </button>
  ),
  TitleGradientText: ({ children, className }: { children: ReactNode; className?: string }) => (
    <span className={className}>{children}</span>
  ),
}))

const { HomeActivationHero } = await import("../src/features/onboarding/HomeActivationHero")
const { isActivationPromptOpen, resetActivationPrompt } = await import(
  "../src/features/onboarding/activationPrompt"
)

const record = { account: "0xacc", tag: "taga" } as unknown as PendingRegistrationRecord

const priced = (
  kind: RegistrationAsk["kind"],
  total: number,
  fee: number,
): Partial<RegistrationAsk> => ({
  kind,
  quote: { total: dai(total), fee: dai(fee), floor: dai(total) },
  sweepFee: dai(0.5),
  fpcCut: dai(0.25),
  scheduleUnavailable: false,
})

let container: HTMLDivElement
let root: Root
const render = () => act(async () => root.render(<HomeActivationHero record={record} />))
const text = (selector: string) => container.querySelector(selector)?.textContent ?? undefined

beforeEach(() => {
  resetActivationPrompt()
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe("HomeActivationHero", () => {
  it("asks a standard registration to buy the tag, with the split under the CTA", async () => {
    h.ask = priced("standard", 15, 5)
    await render()
    expect(text(".ww-home__hero-title")).toBe("Buy your tag")
    expect(text(".ww-home__hero-body")).toBe(
      "Send $15 or more in DAI, USDC, or USDT. Anything above lands in your wallet.",
    )
    expect(text('[data-testid="home-activation-cta"]')).toBe("Send $15")
    expect(text(".ww-home__hero-helper")).toBe("$15 total · $5.25 tag + $9.75 opening balance")
    expect(container.querySelectorAll(".ww-home__hero-token img")).toHaveLength(3)
  })

  it("pins the reservation's deadline under a bought tag", async () => {
    const deadline = new Date(2026, 8, 9, 10, 47)
    h.ask = { ...priced("standard", 15, 5), terms: { deadline: deadline.getTime() / 1000 } }
    await render()
    expect(text('[data-testid="home-reserved-until"]')).toBe("TAG RESERVED UNTILSep 9, 10:47")
  })

  it("asks an earned registration only to activate, at the earned ask", async () => {
    const deadline = new Date(2026, 8, 9, 10, 47)
    h.ask = { ...priced("earned_tag", 5, 0.5), terms: { deadline: deadline.getTime() / 1000 } }
    await render()
    expect(text(".ww-home__hero-title")).toBe("Activate account")
    expect(text(".ww-home__hero-body")).toBe(
      "Send $5 or more in DAI, USDC, or USDT. Then start using private payments.",
    )
    expect(text('[data-testid="home-activation-cta"]')).toBe("Deposit $5")
    expect(container.querySelector(".ww-home__hero-helper")).toBeNull()
    expect(container.querySelector('[data-testid="home-reserved-until"]')).toBeNull()
  })

  it("names the build's ask alone while the schedule behind it is unread", async () => {
    h.ask = { kind: "standard", quote: undefined, scheduleUnavailable: false }
    await render()
    expect(text(".ww-home__hero-body")).toContain("Send $15 or more in")
    expect(text(".ww-home__hero-helper")).toBe("$15 total")
  })

  it("opens the activation sheet from the CTA", async () => {
    h.ask = priced("standard", 15, 5)
    await render()
    expect(isActivationPromptOpen()).toBe(false)
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-testid="home-activation-cta"]')!.click(),
    )
    expect(isActivationPromptOpen()).toBe(true)
  })
})
