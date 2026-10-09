import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@obsidion/web-ds", () => ({
  PrimaryGradientButton: ({
    title,
    onClick,
    isLoading,
    testId,
  }: {
    title: string
    onClick?: () => void
    isLoading?: boolean
    testId?: string
  }) => (
    <button data-testid={testId} onClick={onClick} disabled={isLoading}>
      {title}
    </button>
  ),
}))

const { CreateWalletStep } = await import("../src/features/onboarding/steps/CreateWalletStep")

describe("CreateWalletStep", () => {
  let container: HTMLDivElement
  let root: Root
  const onCreate = vi.fn()
  const onLogIn = vi.fn()
  const onCancel = vi.fn()

  const render = async (props: Partial<Parameters<typeof CreateWalletStep>[0]> = {}) => {
    await act(async () => {
      root.render(
        <CreateWalletStep
          busy={false}
          onCreate={onCreate}
          onLogIn={onLogIn}
          onCancel={onCancel}
          {...props}
        />,
      )
    })
  }
  const button = (text: string) =>
    [...container.querySelectorAll("button")].find((b) => b.textContent === text)!

  beforeEach(() => {
    vi.clearAllMocks()
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("offers one way in, and the way back to an existing wallet", async () => {
    await render()
    expect(container.textContent).toContain("Your money, private by default")
    expect(container.querySelector("input")).toBeNull()
    await act(async () => button("Create wallet").click())
    expect(onCreate).toHaveBeenCalledTimes(1)
    await act(async () => button("I already have a wallet").click())
    expect(onLogIn).toHaveBeenCalledTimes(1)
  })

  it("names the invite above the title only for an invited visitor", async () => {
    await render()
    expect(container.textContent).not.toContain("A friend invited you")
    await render({ invited: true })
    expect(container.firstElementChild?.firstElementChild?.textContent).toBe("A friend invited you")
  })

  it("holds the button while the draw runs, with a cancel, and shows a failed draw", async () => {
    await render({ busy: true })
    expect(button("Create wallet").disabled).toBe(true)
    await act(async () => button("Cancel").click())
    expect(onCancel).toHaveBeenCalledTimes(1)
    await render({ notice: { kind: "error", message: "Couldn't pick a tag for you. Try again." } })
    expect(container.querySelector("[role=alert]")?.textContent).toContain("Try again")
  })
})
