/** The phone menu stays mounted through its close animations, and only those end the close. */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { MobileMenu } from "../../src/ui/shell/MobileMenu/MobileMenu"

/** A promise the test settles, standing in for an animation's `finished`. */
function deferred() {
  let resolve!: () => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

let host: HTMLDivElement
let root: Root
const menu = () => host.querySelector<HTMLDialogElement>("#wallet-menu")
const render = (open: boolean) =>
  act(() =>
    root.render(
      <MobileMenu open={open} onClose={() => {}}>
        <nav />
      </MobileMenu>,
    ),
  )
/** Runs every pending promise callback, the menu's close among them. */
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))
/** The finite animations running under the menu, as `getAnimations` reports them. */
const animate = (dialog: HTMLDialogElement, ...finished: Promise<void>[]) => {
  dialog.getAnimations = () =>
    finished.map(
      (promise) =>
        ({
          effect: { target: dialog, getTiming: () => ({ iterations: 1 }) },
          finished: promise,
        } as unknown as Animation),
    )
}

beforeEach(() => {
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe("MobileMenu", () => {
  it("closes once its animations have finished, and not before", async () => {
    await render(true)
    const slide = deferred()
    const fade = deferred()
    animate(menu()!, slide.promise, fade.promise)
    await render(false)
    await settle()
    expect(menu()).not.toBeNull()
    slide.resolve()
    await settle()
    expect(menu()).not.toBeNull()
    fade.resolve()
    await settle()
    expect(menu()).toBeNull()
  })

  it("keeps closing after a canceled animation until the others finish", async () => {
    await render(true)
    const slide = deferred()
    const fade = deferred()
    animate(menu()!, slide.promise, fade.promise)
    await render(false)
    fade.reject(new DOMException("canceled", "AbortError"))
    await settle()
    expect(menu()).not.toBeNull()
    slide.resolve()
    await settle()
    expect(menu()).toBeNull()
  })

  it("stays open when it reopens before its close has finished", async () => {
    await render(true)
    const dialog = menu()!
    const slide = deferred()
    animate(dialog, slide.promise)
    await render(false)
    await settle()
    expect(menu()).toBe(dialog)
    await render(true)
    slide.resolve()
    await settle()
    expect(menu()).toBe(dialog)
    expect(dialog.hasAttribute("data-closing")).toBe(false)
  })
})
