/**
 * The phone menu stays mounted through its close animations, and only those end the close. A sheet
 * opened from it returns focus to the control that opened the menu.
 */
import { act, useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Modal } from "../../src/ui/parts/Modal"
import { MobileMenu } from "../../src/ui/shell/MobileMenu/MobileMenu"
import { uiRoot } from "../support/uiRoot"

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
    expect(dialog.open).toBe(true)
  })
})

/** A shell's menu whose destinations each close it and open their sheet, as Log out does. */
function Shell() {
  const [open, setOpen] = useState(false)
  const [sheet, setSheet] = useState<string>()
  const go = (destination: string) => () => {
    setOpen(false)
    setSheet(destination)
  }
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open menu
      </button>
      <MobileMenu open={open} onClose={() => setOpen(false)}>
        <nav>
          <button type="button" data-autofocus onClick={() => setOpen(false)}>
            Close menu
          </button>
          <button type="button" onClick={go("Log out")}>
            Log out
          </button>
          <button type="button" onClick={go("Theme")}>
            Theme
          </button>
        </nav>
      </MobileMenu>
      {sheet && (
        <Modal title={sheet} onClose={() => setSheet(undefined)}>
          <p>{sheet}</p>
        </Modal>
      )}
    </>
  )
}

describe("a sheet opened from the menu", () => {
  const button = (name: string) =>
    [...document.querySelectorAll("button")].find(
      (node) => node.textContent === name || node.getAttribute("aria-label") === name,
    )!
  /** Focuses the button and clicks it, as a browser's click does. */
  const press = (name: string) =>
    act(async () => {
      const node = button(name)
      node.focus()
      node.click()
    })

  it("returns focus to Open menu when it closes, after the menu has gone", async () => {
    // jsdom lays nothing out; the menu returns focus only to a control on screen.
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([
      {},
    ] as unknown as DOMRectList)
    const container = document.createElement("div")
    document.body.append(container)
    const shell = uiRoot(container)
    try {
      await act(async () => shell.render(<Shell />))
      for (const destination of ["Log out", "Theme"]) {
        await press("Open menu")
        expect(document.querySelector("#wallet-menu")).not.toBeNull()
        expect(document.activeElement).toBe(button("Close menu"))
        await press(destination)
        await settle()
        expect(document.querySelector("#wallet-menu")).toBeNull()
        const sheet = document.querySelector(`dialog[aria-label="${destination}"]`)!
        expect(sheet.contains(document.activeElement)).toBe(true)
        await press("Close")
        expect(document.querySelector(`dialog[aria-label="${destination}"]`)).toBeNull()
        expect(document.activeElement).toBe(button("Open menu"))
      }
    } finally {
      act(() => shell.unmount())
      container.remove()
      vi.restoreAllMocks()
    }
  })
})
