import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { fmt } from "../../src/lib/fmt"
import { PickerList } from "../../src/ui/PickerList"
import copy from "../../src/ui/PickerList.copy"

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

describe("PickerList", () => {
  let container: HTMLDivElement
  let root: Root
  const onPick = vi.fn()
  const rows = () =>
    [...container.querySelectorAll("[role='option']")].map((r) => r.getAttribute("data-testid"))
  const search = (query: string) =>
    act(async () => {
      const input = container.querySelector<HTMLInputElement>("input[type='search']")!
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, query)
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })

  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    onPick.mockClear()
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () =>
      root.render(
        <PickerList
          searchLabel="Search tokens"
          selected="DAI"
          items={[
            { id: "DAI", icon: null, title: "Dai", tag: "DAI" },
            { id: "USDC", icon: null, title: "USD Coin", tag: "USDC" },
            { id: "USDT", icon: null, title: "Tether", tag: "USDT", comingSoon: true },
          ]}
          onPick={onPick}
        />,
      ),
    )
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("filters by title or ticker, and says so when nothing matches", async () => {
    await search("coin")
    expect(rows()).toEqual(["picker-USDC"])
    expect(container.querySelector("[role='status']")).toBeNull()
    await search("usdt")
    expect(rows()).toEqual(["picker-USDT"])

    await search("  shib ")
    expect(rows()).toEqual([])
    expect(container.querySelector("[role='status']")!.textContent).toBe(
      fmt(copy.noResults, { query: "shib" }),
    )
    expect(container.querySelector("[role='listbox']")).toBeNull()

    await search("")
    expect(rows()).toEqual(["picker-DAI", "picker-USDC", "picker-USDT"])
  })

  it("names the list by its search label without a section, and picks only offered rows", async () => {
    expect(container.querySelector("[role='listbox']")!.getAttribute("aria-label")).toBe(
      "Search tokens",
    )
    expect(container.querySelector("[data-testid='picker-DAI']")!.ariaSelected).toBe("true")
    await act(async () =>
      container.querySelector<HTMLButtonElement>("[data-testid='picker-USDT']")!.click(),
    )
    expect(onPick).not.toHaveBeenCalled()
    await act(async () =>
      container.querySelector<HTMLButtonElement>("[data-testid='picker-USDC']")!.click(),
    )
    expect(onPick).toHaveBeenCalledWith("USDC")
  })
})
