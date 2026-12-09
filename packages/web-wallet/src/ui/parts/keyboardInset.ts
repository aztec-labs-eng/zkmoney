/**
 * Where the on-screen keyboard overlays the page instead of resizing it (iOS Safari ignores
 * `interactive-widget=resizes-content`), the visual viewport is the only measure of what is still
 * visible. A sheet reads the keyboard's inset and the visible height from custom properties on its
 * root and lifts itself above the keyboard; where the page resizes instead, the inset is zero and
 * nothing changes.
 */
import type { RefObject } from "react"
import { useDomEffect } from "./useDomEffect"
import { viewportSettled } from "./viewportSettled"

export const KEYBOARD_INSET_PROPERTY = "--ww-keyboard-inset"
export const VISIBLE_HEIGHT_PROPERTY = "--ww-visible-height"

/**
 * How far the keyboard overlays a box ending at `bottom`, and the visible height; undefined where the
 * viewport is not exposed. Some iOS browsers already end fixed boxes above the keyboard, so measuring
 * the box itself keeps a sheet from being lifted twice.
 */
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

/** Fields that raise the on-screen keyboard. */
const TYPED =
  "input:not([type=checkbox], [type=radio], [type=button], [type=submit]), textarea, [contenteditable]"

/** Whether a field inside `root` has focus, so the keyboard may be up. */
export function typingIn(root: Element): boolean {
  const focused = document.activeElement
  return !!focused && root.contains(focused) && focused.matches(TYPED)
}

/**
 * Keeps the keyboard inset and the visible height on `root` while `active` and a field inside it has
 * focus, following the viewport. Without a focused field there is no keyboard, and Safari's own toolbar
 * resizes, which it makes as a sheet opens, would otherwise lift the sheet and drop it again.
 * `bottomOf` is where the box the keyboard covers ends: a fixed sheet's own box, or the page's height
 * for content in the page's flow.
 */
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
      // A sheet that shrinks above the keyboard starts to scroll from its top, so the field it
      // shrank for goes back into what still shows.
      if (element instanceof HTMLDialogElement && focused instanceof HTMLElement) {
        // The box that scrolls the field shrinks after the viewport does, so its resize counts too.
        const scroller = scrollBoxOf(focused)
        if (scroller) box?.observe(scroller)
        keepInSight(focused, viewport)
      }
    }
    // The box can end above the keyboard only after the viewport's resize, so its own resize counts too.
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

/** The page's height, for `useKeyboardInset` on content in the page's flow. */
export const pageBottom = () => window.innerHeight

/** Scrolls the page so `element` ends above the keyboard, once the keyboard has settled. */
export async function revealAboveKeyboard(element: HTMLElement): Promise<void> {
  await viewportSettled()
  const viewport = window.visualViewport
  if (!viewport || !element.isConnected) return
  const covered = element.getBoundingClientRect().bottom - viewport.offsetTop - viewport.height
  if (covered > 0) window.scrollBy({ top: covered })
}

/** Scrolls a field the keyboard would cover into view within its sheet, once the keyboard has settled. */
export async function revealFocusedField(field: HTMLElement): Promise<void> {
  await viewportSettled()
  const viewport = window.visualViewport
  if (!viewport || document.activeElement !== field) return
  keepInSight(field, viewport)
}

/**
 * Room kept clear under a revealed field. The visual viewport ends at the keyboard, but iOS lays
 * more over the page above it: the keyboard's bar of suggestions and arrows, and Safari's address
 * bar, neither of which any API measures.
 */
const REVEAL_MARGIN = 72

/**
 * Scrolls the box that scrolls `field` inside its sheet, so the field sits in what the visual
 * viewport shows of that box, centered once it has to move. Only that box moves: scrolling the page
 * as well would pan iOS's viewport and put the sheet's top out of reach.
 */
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

/** The nearest box inside the field's dialog that scrolls vertically and has more to show. */
function scrollBoxOf(field: HTMLElement): HTMLElement | undefined {
  const dialog = field.closest("dialog")
  for (let el = field.parentElement; el && el !== dialog; el = el.parentElement) {
    const { overflowY } = getComputedStyle(el)
    if ((overflowY === "auto" || overflowY === "scroll") && el.scrollHeight > el.clientHeight)
      return el
  }
  return undefined
}
