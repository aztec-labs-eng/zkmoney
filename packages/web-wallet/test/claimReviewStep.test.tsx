/** The ticket claim's review: its status says where the claim stands, its error only what stops it. */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@obsidion/web-ds", () => ({
  Icon: () => null,
  PrimaryGradientButton: ({
    title,
    isDisabled,
    onClick,
  }: {
    title: string
    isDisabled?: boolean
    onClick: () => void
  }) => (
    <button disabled={isDisabled} onClick={onClick}>
      {title}
    </button>
  ),
}))
vi.mock("../src/features/onboarding/OnboardingCard", () => ({
  OnboardingCard: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}))
vi.mock("../src/features/onboarding/steps/PaylinkSignupRows", () => ({
  PaylinkSignupRows: ({ speed }: { speed?: React.ReactNode }) => <>{speed}</>,
}))
vi.mock("../src/features/onboarding/steps/SignupStepper", () => ({ SignupStepper: () => null }))
vi.mock("../src/features/operations/OperationHandOff", () => ({ OperationHandOff: () => null }))

const { ClaimReviewStep } = await import("../src/features/onboarding/steps/ClaimReviewStep")

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const quote = { paylink: 10n ** 18n, covers: true } as never
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const render = (props: Partial<Parameters<typeof ClaimReviewStep>[0]>) =>
  act(() =>
    root.render(
      <ClaimReviewStep
        quote={quote}
        tokenSymbol="DAI"
        tokenDecimals={18}
        busy={false}
        onClaim={() => {}}
        onClose={() => {}}
        {...props}
      />,
    ),
  )
const claim = () => [...container.querySelectorAll("button")].find((b) => b.textContent === "Claim")

describe("ClaimReviewStep", () => {
  it("shows a claim that went out as its status, with no Claim and no error", () => {
    render({ status: "This payment is already claimed.", settled: true })
    expect(container.querySelector(".ww-claim-review__status")?.textContent).toBe(
      "This payment is already claimed.",
    )
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(claim()).toBeUndefined()
  })

  it("offers no speed and no shortfall once the claim is at work or out", () => {
    const speed = <button>Faster</button>
    render({ quote: { paylink: 10n ** 18n, covers: false } as never, speed })
    expect(container.textContent).toContain("Faster")
    expect(container.textContent).toContain("This payment cannot cover the account deposit.")
    render({ quote: { paylink: 10n ** 18n, covers: false } as never, speed, settled: true })
    expect(container.textContent).not.toContain("Faster")
    expect(container.querySelector('[role="alert"]')).toBeNull()
  })

  it("keeps the error slot for what stops the claim", () => {
    render({ status: "Unclaimed", error: "This link was already claimed.", claimable: false })
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "This link was already claimed.",
    )
    expect(claim()?.disabled).toBe(true)
  })
})
