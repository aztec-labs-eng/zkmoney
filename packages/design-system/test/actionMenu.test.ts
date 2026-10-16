import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { expect, it, vi } from "vitest"
import { ActionMenu } from "../src/components/ActionMenu"

it("batches ancestor scrolling and menu resizing, then releases all placement work on close", async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const frames = new Map<number, FrameRequestCallback>()
  let nextFrame = 0
  let resize: ResizeObserverCallback = () => {}
  let menuHeight = 100
  const disconnect = vi.fn()
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++nextFrame, callback)
    return nextFrame
  })
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id))
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: ResizeObserverCallback) {
        resize = callback
      }
      observe = vi.fn()
      disconnect = disconnect
    },
  )
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe = vi.fn()
      disconnect = disconnect
    },
  )
  const bounds = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      return (
        this.getAttribute("role") === "menu"
          ? { left: 0, right: 216, top: 0, bottom: menuHeight, width: 216, height: menuHeight }
          : { left: 500, right: 540, top: 700, bottom: 740, width: 40, height: 40 }
      ) as DOMRect
    })
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  const flushFrame = () => {
    const callbacks = [...frames.values()]
    frames.clear()
    act(() => callbacks.forEach((callback) => callback(0)))
  }
  try {
    await act(async () =>
      root.render(
        createElement(ActionMenu, {
          label: "Options",
          actions: [{ title: "Export" }],
          renderTrigger: (props) => createElement("button", props, "Options"),
        }),
      ),
    )
    const trigger = container.querySelector<HTMLButtonElement>("button")!
    await act(async () => trigger.click())
    const menu = document.querySelector<HTMLElement>('[role="menu"]')!
    expect(menu.style.top).toBe("594px")
    bounds.mockClear()
    for (let i = 0; i < 100; i++) container.dispatchEvent(new Event("scroll"))
    expect(frames.size).toBe(1)
    expect(bounds).not.toHaveBeenCalled()
    flushFrame()
    expect(bounds).toHaveBeenCalledTimes(2)

    menu.dispatchEvent(new Event("scroll"))
    expect(frames.size).toBe(0)
    menuHeight = 200
    act(() => resize([], {} as ResizeObserver))
    expect(frames.size).toBe(1)
    flushFrame()
    expect(menu.style.top).toBe("494px")
    expect(document.activeElement?.textContent).toBe("Export")

    container.dispatchEvent(new Event("scroll"))
    expect(frames.size).toBe(1)
    await act(async () => trigger.click())
    expect(frames.size).toBe(0)
    expect(disconnect).toHaveBeenCalledTimes(2)
    container.dispatchEvent(new Event("scroll"))
    window.dispatchEvent(new Event("resize"))
    expect(frames.size).toBe(0)
  } finally {
    await act(async () => root.unmount())
    container.remove()
    bounds.mockRestore()
    vi.unstubAllGlobals()
  }
})
