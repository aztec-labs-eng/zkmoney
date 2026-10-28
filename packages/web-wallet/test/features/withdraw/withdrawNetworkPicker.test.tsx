import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { WithdrawReview } from "../../../src/features/withdraw/WithdrawReview"

const RECIPIENT = "0x000000000000000000000000000000000000bEEF"

describe("the withdraw review's network", () => {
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

  const render = (onNetwork?: () => void) =>
    act(() =>
      root.render(
        <WithdrawReview
          recipient={RECIPIENT}
          asset="DAI"
          send="$2"
          fee="$0.20"
          total="$2.20"
          onNetwork={onNetwork}
        />,
      ),
    )
  const picker = () =>
    container.querySelector<HTMLButtonElement>('[data-testid="withdraw-network"]')

  it("opens the chain choice where another chain is offered", () => {
    const onNetwork = vi.fn()
    render(onNetwork)
    act(() => picker()!.click())
    expect(onNetwork).toHaveBeenCalledOnce()
  })

  it("stays a plain Ethereum row without one", () => {
    render()
    expect(picker()).toBeNull()
    expect(container.textContent).toContain("Ethereum · 1 withdrawal")
  })
})
