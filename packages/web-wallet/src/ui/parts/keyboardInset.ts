import type { RefObject } from "react"
import { useDomEffect } from "./useDomEffect"
import { viewportSettled } from "./viewportSettled"

export const KEYBOARD_INSET_PROPERTY = "--ww-keyboard-inset"
export const VISIBLE_HEIGHT_PROPERTY = "--ww-visible-height"

export function keyboardInset(
  win: Window = window,
  bottom = win.innerHeight,
): { inset: number; visible: number } | undefined {
  const viewport = win.visualViewport
  if (!viewport) return undefined
  const visible = Math.round(viewport.height)
  return {
    inset: Math.max(0, Math.round(bottom - viewport.height - viewport.offsetTop)),
    visible,
  }
}

const TYPED =
  "input:not([type=checkbox], [type=radio], [type=button], [type=submit]), textarea, [contenteditable]"

export function typingIn(root: Element): boolean {
  const focused = document.activeElement
  return !!focused && root.contains(focused) && focused.matches(TYPED)
}

export function useKeyboardInset(
  root: RefObject<HTMLElement | null>,
  active = true,
  bottomOf: (element: HTMLElement) => number = (element) => element.getBoundingClientRect().bottom,
): void {
  useDomEffect(() => {
    const viewport = window.visualViewport
    const element = root.current
    if (!active || !viewport || !element) return
    const clear = () => {
      element.style.removeProperty(KEYBOARD_INSET_PROPERTY)
      element.style.removeProperty(VISIBLE_HEIGHT_PROPERTY)
    }
    const apply = () => {
      const focused = document.activeElement
      const measured =
        focused &&
        element.contains(focused) &&
        focused.matches(TYPED) &&
        keyboardInset(window, bottomOf(element))
      if (!measured) return clear()
      element.style.setProperty(KEYBOARD_INSET_PROPERTY, `${measured.inset}px`)
      element.style.setProperty(VISIBLE_HEIGHT_PROPERTY, `${measured.visible}px`)
      if (element instanceof HTMLDialogElement && focused instanceof HTMLElement) {
        const scroller = scrollBoxOf(focused)
        if (scroller) box?.observe(scroller)
        keepInSight(focused, viewport)
      }
    }
    const box = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(apply)
    box?.observe(element, { box: "border-box" })
    apply()
    window.addEventListener("resize", apply)
    viewport.addEventListener("resize", apply)
    viewport.addEventListener("scroll", apply)
    element.addEventListener("focusin", apply)
    element.addEventListener("focusout", apply)
    return () => {
      box?.disconnect()
      window.removeEventListener("resize", apply)
      viewport.removeEventListener("resize", apply)
      viewport.removeEventListener("scroll", apply)
      element.removeEventListener("focusin", apply)
      element.removeEventListener("focusout", apply)
      clear()
    }
  }, [root, active, bottomOf])
}

export const pageBottom = () => window.innerHeight

export async function revealAboveKeyboard(element: HTMLElement): Promise<void> {
  await viewportSettled()
  const viewport = window.visualViewport
  if (!viewport || !element.isConnected) return
  const covered = element.getBoundingClientRect().bottom - viewport.offsetTop - viewport.height
  if (covered > 0) window.scrollBy({ top: covered })
}

export async function revealFocusedField(field: HTMLElement): Promise<void> {
  await viewportSettled()
  const viewport = window.visualViewport
  if (!viewport || document.activeElement !== field) return
  keepInSight(field, viewport)
}

const REVEAL_MARGIN = 72

function keepInSight(field: HTMLElement, viewport: VisualViewport): void {
  const scroller = scrollBoxOf(field)
  if (!scroller) return
  const box = scroller.getBoundingClientRect()
  const top = Math.max(box.top, viewport.offsetTop)
  const bottom = Math.min(box.bottom, viewport.offsetTop + viewport.height)
  const shown = field.getBoundingClientRect()
  if (shown.top >= top && shown.bottom + REVEAL_MARGIN <= bottom) return
  scroller.scrollTop += (shown.top + shown.bottom) / 2 - (top + bottom) / 2
}

function scrollBoxOf(field: HTMLElement): HTMLElement | undefined {
  const dialog = field.closest("dialog")
  for (let el = field.parentElement; el && el !== dialog; el = el.parentElement) {
    const { overflowY } = getComputedStyle(el)
    if ((overflowY === "auto" || overflowY === "scroll") && el.scrollHeight > el.clientHeight)
      return el
  }
  return undefined
}
