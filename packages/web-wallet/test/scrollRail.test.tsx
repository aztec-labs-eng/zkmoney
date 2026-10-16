import { act, useRef } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { useScrollRail } from "../src/ui/scrollRail"

let root: Root
let container: HTMLDivElement
let resize: ResizeObserverCallback
let frames: Map<number, FrameRequestCallback>
let nextFrame: number
const disconnect = vi.fn()

function Rail({ active = true, sheet = false }: { active?: boolean; sheet?: boolean }) {
  const scroll = useRef<HTMLDivElement>(null)
  const rail = useRef<HTMLDivElement>(null)
  const thumb = useRef<HTMLDivElement>(null)
  useScrollRail(scroll, rail, thumb, active, sheet)
  return (
    <div>
      <div ref={scroll} data-scroll>
        <div />
      </div>
      <div ref={rail} data-rail>
        <div ref={thumb} />
      </div>
    </div>
  )
}

beforeEach(() => {
  vi.useFakeTimers()
  disconnect.mockReset()
  frames = new Map()
  nextFrame = 0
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
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function flushFrame() {
  const callbacks = [...frames.values()]
  frames.clear()
  act(() => callbacks.forEach((callback) => callback(0)))
}

async function setup(sheet = false) {
  await act(async () => root.render(<Rail sheet={sheet} />))
  const scroll = container.querySelector<HTMLElement>("[data-scroll]")!
  const rail = container.querySelector<HTMLElement>("[data-rail]")!
  const thumb = rail.firstElementChild as HTMLElement
  let height = 200
  const scrollHeight = vi.fn(() => 1000)
  const clientHeight = vi.fn(() => height)
  const railHeight = vi.fn(() => 200)
  Object.defineProperties(scroll, {
    scrollHeight: { configurable: true, get: scrollHeight },
    clientHeight: { configurable: true, get: clientHeight },
    offsetTop: { configurable: true, value: 12 },
  })
  Object.defineProperty(rail, "clientHeight", { configurable: true, get: railHeight })
  act(() => resize([], {} as ResizeObserver))
  flushFrame()
  scrollHeight.mockClear()
  clientHeight.mockClear()
  railHeight.mockClear()
  return {
    scroll,
    rail,
    thumb,
    scrollHeight,
    clientHeight,
    railHeight,
    setHeight: (value: number) => {
      height = value
    },
  }
}

it("batches scroll events without repeating layout measurements or sheet sizing", async () => {
  const { scroll, rail, thumb, scrollHeight, clientHeight, railHeight } = await setup(true)
  const style = vi.spyOn(rail.style, "height", "set")
  for (let i = 1; i <= 100; i++) {
    scroll.scrollTop = i * 5
    scroll.dispatchEvent(new Event("scroll"))
  }
  expect(frames.size).toBe(1)
  flushFrame()
  expect(scrollHeight).not.toHaveBeenCalled()
  expect(clientHeight).not.toHaveBeenCalled()
  expect(railHeight).not.toHaveBeenCalled()
  expect(style).not.toHaveBeenCalled()
  expect(thumb.style.height).toBe("40px")
  expect(thumb.style.transform).toBe("translateY(100px)")
  expect(rail.hasAttribute("data-scrolling")).toBe(true)
  act(() => vi.advanceTimersByTime(900))
  expect(rail.hasAttribute("data-scrolling")).toBe(false)
  style.mockRestore()
})

it("remeasures changed geometry and bounds the thumb during elastic overscroll", async () => {
  const { scroll, thumb, setHeight } = await setup()
  setHeight(400)
  scroll.scrollTop = 300
  act(() => resize([], {} as ResizeObserver))
  flushFrame()
  expect(thumb.style.height).toBe("80px")
  expect(thumb.style.transform).toBe("translateY(60px)")
  scroll.scrollTop = -20
  scroll.dispatchEvent(new Event("scroll"))
  flushFrame()
  expect(thumb.style.transform).toBe("translateY(0px)")
  scroll.scrollTop = 1000
  scroll.dispatchEvent(new Event("scroll"))
  flushFrame()
  expect(thumb.style.transform).toBe("translateY(120px)")
})

it("releases observers, listeners, animation frames, and the fade timer when disabled", async () => {
  const { scroll, rail } = await setup()
  scroll.dispatchEvent(new Event("scroll"))
  flushFrame()
  scroll.dispatchEvent(new Event("scroll"))
  expect(frames.size).toBe(1)
  expect(vi.getTimerCount()).toBe(1)
  await act(async () => root.render(<Rail active={false} />))
  expect(disconnect).toHaveBeenCalledOnce()
  expect(frames.size).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
  expect(rail.hasAttribute("data-scrolling")).toBe(false)
  scroll.dispatchEvent(new Event("scroll"))
  scroll.dispatchEvent(new Event("wheel"))
  expect(frames.size).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})
