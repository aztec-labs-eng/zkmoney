import { act } from "react"
import { createRoot } from "react-dom/client"
import { expect, it } from "vitest"
import DemoWallet from "../../src/demo/DemoWallet"

it("only deducts the reviewed amount once and restores the fixture on a fresh visit", async () => {
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  const find = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)
  const click = (id: string) => act(() => find(id)!.click())
  const visit = (key: string) =>
    root.render(<DemoWallet key={key} onExit={() => root.render(null)} />)
  try {
    await act(() => visit("first"))
    await click("practice-send")
    const dialog = host.querySelector("dialog")!
    expect(dialog.open).toBe(true)
    dialog.querySelector("select")!.value = "10"
    await click("practice-cancel")
    expect(dialog.open).toBe(false)
    expect(find("practice-balance")?.textContent).toBe("$100.00")
    await click("practice-send")
    await click("practice-confirm")
    expect(dialog.open).toBe(false)
    expect(find("practice-balance")?.textContent).toBe("$90.00")
    expect(host.querySelector("main")?.textContent).toContain("−$10.00")
    expect(find("practice-send")).toBeNull()
    await act(() => host.querySelector<HTMLElement>("main button")!.click())
    expect(host.childElementCount).toBe(0)
    await act(() => visit("second"))
    expect(find("practice-balance")?.textContent).toBe("$100.00")
    expect(host.querySelector("main")?.textContent).not.toContain("−$10.00")
  } finally {
    await act(() => root.unmount())
    host.remove()
  }
})
