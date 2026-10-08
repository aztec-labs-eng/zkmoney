import { act } from "react"
import { createRoot } from "react-dom/client"
import { describe, expect, it } from "vitest"
import { GoldenTicketHead } from "../src/features/onboarding/steps/GoldenTicketHead"

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const ONE = 10n ** 18n

async function render(amount?: bigint) {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const container = document.createElement("div")
  const root = createRoot(container)
  await act(async () =>
    root.render(<GoldenTicketHead amount={amount} tokenDecimals={18} tokenSymbol="DAI" />),
  )
  return { container, unmount: () => act(async () => root.unmount()) }
}

describe("GoldenTicketHead", () => {
  it("shows the badge, the title and what the link pays, at two decimals", async () => {
    const { container, unmount } = await render(25n * ONE)
    expect(container.textContent).toContain("Golden ticket")
    expect(container.querySelector("h2")?.textContent).toBe("Pick any name, free")
    expect(container.textContent).toContain("@sender sent you")
    expect(container.querySelector('[data-testid="paylink-signup-paylink"]')?.textContent).toBe(
      "25.00 DAI",
    )
    await unmount()
  })

  it("floors the amount to cents rather than rounding it up", async () => {
    const { container, unmount } = await render(20n * ONE - ONE / 1000n)
    expect(container.querySelector('[data-testid="paylink-signup-paylink"]')?.textContent).toBe(
      "19.99 DAI",
    )
    await unmount()
  })

  it("leaves the payment card out until the amount is read", async () => {
    const { container, unmount } = await render(undefined)
    expect(container.querySelector("h2")?.textContent).toBe("Pick any name, free")
    expect(container.textContent).not.toContain("sent you")
    await unmount()
  })
})
