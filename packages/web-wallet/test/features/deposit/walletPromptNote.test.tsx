/** The stall note under a sheet's wallet stage, with the way back to its form. */
import { act } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createRoot, type Root } from "react-dom/client"
import { WalletPromptNote } from "../../../src/features/deposit/WalletPromptNote/WalletPromptNote"

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

describe("WalletPromptNote", () => {
  it("offers Cancel only with a handler", async () => {
    const onCancel = vi.fn()
    await act(async () =>
      root.render(<WalletPromptNote walletName="Rainbow" onCancel={onCancel} />),
    )
    expect(container.querySelector('[role="status"]')).not.toBeNull()
    await act(async () => container.querySelector("button")!.click())
    expect(onCancel).toHaveBeenCalledOnce()
    await act(async () => root.render(<WalletPromptNote />))
    expect(container.querySelector("button")).toBeNull()
  })
})
