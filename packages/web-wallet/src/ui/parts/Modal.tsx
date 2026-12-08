import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type AnimationEventHandler,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  type SyntheticEvent,
} from "react"
import { createPortal } from "react-dom"
import { GradientText, TopNavIconButton } from "@obsidion/web-ds"
import { afterAnimations } from "./afterAnimations"
import { revealFocusedField, typingIn, useKeyboardInset } from "./keyboardInset"
import { settleStep, useStepDir, type StepDir } from "./flow/useFlowSteps"
import flowStyles from "./flow/flow.module.css"
import { useDomEffect, useDomLayoutEffect } from "./useDomEffect"
import { useDialogLayers, type DialogLayers } from "../../app/dialogLayers"
import { useSheetAttention } from "./AttentionProvider/AttentionProvider"

type ModalLifecycle = { suspend: () => void; resume: () => void }
const SuspensionContext = createContext<{
  suspended: boolean
  register: (modal: ModalLifecycle) => () => void
} | null>(null)

/** Body-portaled dialogs need native sheets to release both the top layer and background inertness. */
export function ModalSuspension({
  suspended,
  children,
}: {
  suspended: boolean
  children: ReactNode
}) {
  const modals = useRef(new Set<ModalLifecycle>())
  const active = useRef(false)
  const register = useCallback((modal: ModalLifecycle) => {
    modals.current.add(modal)
    if (active.current) modal.suspend()
    else modal.resume()
    return () => {
      modals.current.delete(modal)
    }
  }, [])
  useDomLayoutEffect(() => {
    active.current = suspended
    // Close from the top down; reopen in original show order so nested sheets stay on top.
    const stack = [...modals.current]
    if (suspended) stack.reverse().forEach((modal) => modal.suspend())
    else stack.forEach((modal) => modal.resume())
  }, [suspended])
  const value = useMemo(() => ({ suspended, register }), [suspended, register])
  return <SuspensionContext.Provider value={value}>{children}</SuspensionContext.Provider>
}

/** Opens a sheet in the current mode; `aria-modal` follows, since a non-modal sheet leaves the page reachable. */
function present(dialog: HTMLDialogElement, layers: DialogLayers) {
  const nonModal = layers.nonModal.get()
  dialog.setAttribute("aria-modal", String(!nonModal))
  if (nonModal) dialog.show()
  else dialog.showModal()
}

/**
 * Reopens a sheet that stays on screen, landing every animation the reopen restarted at its end.
 * A looping one keeps looping: `finish()` throws on an infinite animation.
 */
function inPlace(dialog: HTMLDialogElement, open: () => void) {
  open()
  for (const animation of dialog.getAnimations?.({ subtree: true }) ?? []) {
    if (animation.effect?.getTiming().iterations !== Infinity) animation.finish()
  }
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/** React autofocus runs while the native dialog is hidden; explicit targets are focused after show. */
function focusDialog(dialog: HTMLDialogElement, options?: FocusOptions) {
  const requested = dialog.querySelector<HTMLElement>("[data-autofocus], .ww-autofocus input")
  if (requested && requested.closest("dialog") === dialog && !requested.matches(":disabled")) {
    requested.focus(options)
    if (document.activeElement === requested) return
  }
  const card = dialog.querySelector<HTMLElement>(":scope > .ww-modal")
  ;(card ?? dialog).focus(options)
}

/**
 * The field is focused at once, so iOS still opens its keyboard, without scrolling; once the open
 * animation has ended it is scrolled into view where the sheet landed.
 */
function focusDialogAfterOpen(dialog: HTMLDialogElement) {
  const card = dialog.querySelector<HTMLElement>(":scope > .ww-modal")
  if (!card?.getAnimations?.().length) return focusDialog(dialog)
  focusDialog(dialog, { preventScroll: true })
  afterAnimations(
    card,
    (target) => target === card,
    () => {
      const active = document.activeElement
      if (
        dialog.open &&
        active instanceof HTMLElement &&
        active !== card &&
        dialog.contains(active)
      )
        active.scrollIntoView?.({ block: "nearest" })
    },
  )
}

/**
 * Plays an unmounted sheet's exit on an inert copy of it in the top layer. A popover, not a modal
 * dialog, so focus stays where the real close put it.
 */
function playClosing(dialog: HTMLDialogElement) {
  if (reducedMotion() || typeof dialog.showPopover !== "function") return
  const ghost = dialog.cloneNode(true) as HTMLDialogElement
  const scrolled: [number, number][] = []
  dialog.querySelectorAll("*").forEach((el, i) => {
    if (el.scrollTop > 0) scrolled.push([i, el.scrollTop])
  })
  const shown = new Set(document.querySelectorAll("dialog.ww-modal-overlay[open]"))
  // Once the commit is through, before paint; the node is still in the page after a StrictMode
  // remount or a reopen.
  queueMicrotask(() => {
    if (dialog.isConnected) return
    // A sheet that replaced this one plays its own entrance.
    if ([...document.querySelectorAll("dialog.ww-modal-overlay[open]")].some((d) => !shown.has(d)))
      return
    const nodes = ghost.querySelectorAll("*")
    ghost.removeAttribute("open")
    ghost.removeAttribute("aria-modal")
    ghost.setAttribute("inert", "")
    ghost.setAttribute("aria-hidden", "true")
    ghost.setAttribute("popover", "manual")
    ghost.dataset.closing = ""
    ghost.style.pointerEvents = "none"
    ghost.querySelectorAll(":scope > .ww-modal[inert]").forEach((card) => card.remove())
    ghost.querySelectorAll<HTMLElement>(":scope > .ww-modal").forEach((card) => {
      card.style.animation = ""
      card.style.display = ""
      delete card.dataset.phase
    })
    // On the body: a page's own rules must not reach it.
    document.body.appendChild(ghost)
    ghost.showPopover()
    for (const [i, top] of scrolled) nodes[i].scrollTop = top
    afterAnimations(
      ghost,
      () => true,
      () => {
        if (ghost.matches(":popover-open")) ghost.hidePopover()
        ghost.remove()
      },
    )
  })
}

/** Native modal dialogs make the background inert and keep nested sheets in focus order. */
function useDialogFocus() {
  const layers = useDialogLayers()
  const suspension = useContext(SuspensionContext)
  const register = suspension?.register
  const overlay = useRef<HTMLDialogElement>(null)
  const opener = useRef<Element | null>(null)
  const closing = useRef(false)
  const opened = useRef(false)
  const paused = useRef(false)
  const cleanupCloseEvents = useRef(0)
  useDomLayoutEffect(() => {
    closing.current = false
    const dialog = overlay.current
    return () => {
      closing.current = true
      opened.current = false
      const focused = document.activeElement
      const destination =
        focused instanceof HTMLElement && focused !== document.body && !dialog?.contains(focused)
          ? focused
          : null
      if (dialog?.open) {
        playClosing(dialog)
        cleanupCloseEvents.current += 1
        dialog.close()
      }
      // Native close restores prior focus; preserve a destination that already took focus.
      if (destination?.isConnected) destination.focus({ preventScroll: true })
      // Dialog shims may leave focus in the closing surface instead of restoring the opener.
      else if (
        opener.current instanceof HTMLElement &&
        opener.current.isConnected &&
        (document.activeElement === document.body || dialog?.contains(document.activeElement))
      )
        opener.current.focus({ preventScroll: true })
    }
  }, [])
  // Earlier cleanups, and the layout effect that starts the menu's close, return focus to their
  // openers before this capture.
  useDomEffect(() => {
    const dialog = overlay.current
    if (!dialog?.isConnected || closing.current) return
    opener.current = document.activeElement
    opened.current = true
    let returnFocus: HTMLElement | null = null
    let lowered = false
    const lifecycle: ModalLifecycle = {
      // Drops an open sheet out of the top layer but leaves it on screen under the body portal.
      suspend() {
        paused.current = true
        if (!dialog.open) return
        const focused = document.activeElement
        returnFocus = focused instanceof HTMLElement && dialog.contains(focused) ? focused : null
        cleanupCloseEvents.current += 1
        dialog.close()
        dialog.setAttribute("aria-modal", "false")
        inPlace(dialog, () => dialog.show())
        // show() focuses the sheet's card; the dialog that suspends it records the focused element as the one to
        // return to when it closes, which is the control that opened it.
        returnFocus?.focus({ preventScroll: true })
        lowered = true
      },
      resume() {
        paused.current = false
        const wasLowered = lowered
        lowered = false
        if (!dialog.isConnected || closing.current || (dialog.open && !wasLowered)) return
        if (dialog.open) {
          cleanupCloseEvents.current += 1
          dialog.close()
        }
        if (wasLowered) inPlace(dialog, () => present(dialog, layers))
        else present(dialog, layers)
        if (returnFocus?.isConnected && dialog.contains(returnFocus))
          returnFocus.focus({ preventScroll: true })
        if (!returnFocus || !dialog.contains(document.activeElement)) focusDialogAfterOpen(dialog)
        returnFocus = null
      },
    }
    // Reopens an open sheet in the current mode; the close it queues is not a dismissal. Sheets
    // subscribe in show order and are told in that order, so reopened modals stack as they did.
    const remove = layers.nonModal.subscribe(() => {
      if (!dialog.open) return
      const focused = document.activeElement
      cleanupCloseEvents.current += 1
      dialog.close()
      inPlace(dialog, () => present(dialog, layers))
      if (focused instanceof HTMLElement && dialog.contains(focused))
        focused.focus({ preventScroll: true })
    })
    const unregister = register?.(lifecycle)
    if (!register) lifecycle.resume()
    return () => {
      remove()
      unregister?.()
    }
  }, [register, layers])
  return {
    overlay,
    closing,
    opened,
    paused,
    cleanupCloseEvents,
    suspended: suspension?.suspended ?? false,
    layers,
  }
}

const FrameContext = createContext(false)
export const useModalFrame = () => useContext(FrameContext)

/** A persistent overlay for sequences that replace their card between steps. */
export function ModalFrame({
  label,
  role = "dialog",
  onClose,
  closeOnBackdrop = true,
  overlayClassName,
  frameRef,
  onAnimationEnd,
  children,
}: {
  label?: string
  role?: "dialog" | "alertdialog"
  onClose?: () => void
  /** False keeps the sheet open on a click outside it; the close button and Escape still close. */
  closeOnBackdrop?: boolean
  overlayClassName?: string
  frameRef?: RefObject<HTMLDialogElement | null>
  /** Every animation that ends inside the frame, bubbled. */
  onAnimationEnd?: AnimationEventHandler<HTMLElement>
  children: ReactNode
}) {
  const { overlay, closing, opened, paused, cleanupCloseEvents, suspended, layers } =
    useDialogFocus()
  useSheetAttention()
  const setOverlay = useCallback(
    (node: HTMLDialogElement | null) => {
      overlay.current = node
      if (frameRef) frameRef.current = node
    },
    [overlay, frameRef],
  )
  useKeyboardInset(overlay)
  /** Where the last press on the overlay started, and whether a field had the keyboard up then. */
  const press = useRef<{ target: EventTarget; typing: boolean } | null>(null)
  useDomLayoutEffect(() => {
    const dialog = overlay.current
    // Native dismissal may change the step while keeping this frame mounted.
    if (
      !suspended &&
      !paused.current &&
      opened.current &&
      dialog?.isConnected &&
      !dialog.open &&
      !closing.current
    ) {
      present(dialog, layers)
      focusDialog(dialog)
    }
    // A replaced sequence card can remove the focused control without replacing the dialog.
    if (dialog?.open && document.activeElement === document.body) {
      const card = dialog.querySelector<HTMLElement>(":scope > .ww-modal")
      ;(card ?? dialog).focus({ preventScroll: true })
    }
  })
  const onKeyDown = (e: KeyboardEvent<HTMLDialogElement>) => {
    const dialog = overlay.current
    if (!dialog || (e.target as HTMLElement).closest("dialog") !== dialog) return
    if (e.key === "Escape") {
      e.preventDefault()
      e.stopPropagation()
      onClose?.()
      return
    }
    if (e.key !== "Tab") return
    const items = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
      (item) => !item.closest("[hidden], [inert]") && item.closest("dialog") === dialog,
    )
    if (items.length === 0) {
      e.preventDefault()
      return
    }
    const first = items[0]
    const last = items[items.length - 1]
    const active = document.activeElement
    const card = dialog.querySelector(":scope > .ww-modal")
    if (e.shiftKey && (active === first || active === card || active === dialog)) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && active === last) {
      e.preventDefault()
      first.focus()
    }
  }
  return (
    <FrameContext.Provider value={true}>
      <dialog
        ref={setOverlay}
        tabIndex={-1}
        role={role}
        aria-modal="true"
        aria-label={label}
        className={["ww-modal-overlay", overlayClassName].filter(Boolean).join(" ")}
        onKeyDown={onKeyDown}
        onAnimationEnd={onAnimationEnd}
        onFocus={(e) => {
          const field = e.target
          if (field instanceof HTMLElement && field.matches("input, textarea, select"))
            void revealFocusedField(field)
        }}
        onClose={(e) => {
          e.stopPropagation()
          if (e.target !== e.currentTarget) return
          // Cleanup queues a close event, which can arrive after StrictMode reopens this node.
          if (cleanupCloseEvents.current > 0) {
            cleanupCloseEvents.current -= 1
            return
          }
          const dialog = e.currentTarget
          if (suspended || closing.current || !dialog.isConnected || dialog.open) return
          if (onClose) onClose()
          else {
            present(dialog, layers)
            focusDialog(dialog)
          }
        }}
        // A top sheet must not trigger an underlying panel’s document outside-click listener.
        onMouseDown={(e) => e.stopPropagation()}
        // Read as the press starts: on a phone the press itself drops the keyboard, the sheet slides
        // down, and its click lands beside the sheet, even for a press made on it.
        onPointerDown={(e) => {
          press.current = { target: e.target, typing: typingIn(e.currentTarget) }
        }}
        onClick={(e) => {
          if (e.target !== e.currentTarget) return
          const started = press.current
          press.current = null
          const dialog = e.currentTarget
          // A press beside the sheet closes it, keyboard or not.
          if (!started?.typing || started.target === dialog) {
            if (closeOnBackdrop) onClose?.()
            return
          }
          // A press on the sheet that the keyboard's drop moved off it: a control still gets it,
          // anywhere else it only puts the keyboard away.
          const control =
            started.target instanceof Element ? started.target.closest("button, a[href]") : null
          if (control instanceof HTMLElement && dialog.contains(control)) return control.click()
          const active = document.activeElement
          if (active instanceof HTMLElement && dialog.contains(active)) active.blur()
        }}
        onCancel={(e: SyntheticEvent) => {
          e.preventDefault()
          e.stopPropagation()
          onClose?.()
        }}
      >
        {children}
      </dialog>
    </FrameContext.Provider>
  )
}

/** The steps host a `Modal` renders into; null outside one and inside a step's own content. */
type StepsHost = {
  className?: string
  dir?: StepDir
  setClose: (close: (() => void) | undefined) => void
  /** A step's own card changed under the host, so the host swaps it in. */
  sync: () => void
}
const StepsContext = createContext<StepsHost | null>(null)

/** The flow card's easing (`--flow-ease`); outside a flow card, the same curve. */
const EASE = "var(--flow-ease, cubic-bezier(0.16, 1, 0.3, 1))"
const HEIGHT_TRANSITION = `height 0.2s ${EASE}`
/** A step swap's resize length: the card's `--flow-resize` (`ui/parts/flow/flow.module.css`), else 264ms. */
const resizeMs = (el: HTMLElement) => {
  const value = getComputedStyle(el).getPropertyValue("--flow-resize").trim()
  const n = parseFloat(value)
  if (!Number.isFinite(n)) return 264
  return value.endsWith("ms") ? n : value.endsWith("s") ? n * 1000 : n
}
/** How far into a card's resize the next step starts entering. */
const ENTER_AT = 0.5
/** The card's own motion, and its step's: the animations on its children. */
const own = (card: Element) => (target: Element) => target === card
const steps = (card: Element) => (target: Element) => target.parentElement === card

/** A card's layout size, unrounded, so a height set from it is the one the card takes unset. */
const layoutSize = (el: HTMLElement) => {
  const style = getComputedStyle(el)
  return { w: parseFloat(style.width), h: parseFloat(style.height) }
}

const reducedMotion = () => !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches

/**
 * Eases the overlay's card between sizes. A step swap runs in three phases, named on the card as
 * `data-phase`: the old card, put back as an inert ghost taking the new card's `data-dir`, plays
 * `leave`; the new card, its step hidden, resizes from the old size (`resize`); then its step plays
 * `enter`. Content that changes in place eases the card's height. Reduced motion swaps at once.
 */
function useCardSteps(dialog: RefObject<HTMLDialogElement | null>, enabled: boolean, auto = true) {
  const card = useRef<HTMLElement | null>(null)
  const size = useRef<{ w: number; h: number } | null>(null)
  const detach = useRef<(() => void) | null>(null)
  const stop = useRef<(() => void) | null>(null)
  /** Swaps in the card React rendered, when it is not the one shown. */
  const sync = useCallback(() => {
    function animate(el: HTMLElement): void {
      if (stop.current) return
      const prev = size.current?.h ?? null
      el.style.height = ""
      // Layout size, so the card's own open transform does not skew it.
      const measured = layoutSize(el)
      const next = measured.h || 0
      // A closed dialog lays out nothing, so the card opens at its first real height.
      size.current = next ? measured : null
      if (prev === null || !next || Math.abs(next - prev) <= 1) return
      // While a field is typed into, the keyboard is what resizes the card. The ease clips the card
      // and lets it scroll again after, which on iOS throws its scroll back to the top and the
      // field under the keyboard.
      if (typingIn(el)) return
      if (reducedMotion()) return
      el.dataset.resizing = ""
      el.style.overflow = "hidden"
      el.style.height = `${prev}px`
      void el.offsetHeight
      el.style.transition = HEIGHT_TRANSITION
      el.style.height = `${next}px`
      let cancelEnd = () => {}
      // Content replaced mid-ease turns the card to its new height from where it is. Landing on
      // the old height first would clip the new content, then move it under a press.
      const turn = new MutationObserver(() => {
        const at = layoutSize(el)
        clear()
        size.current = at.h ? at : null
        animate(el)
      })
      const clear = () => {
        cancelEnd()
        turn.disconnect()
        el.style.transition = ""
        el.style.height = ""
        el.style.overflow = ""
        delete el.dataset.resizing
        stop.current = null
      }
      // A change the observer does not see is caught up from where the card landed.
      const done = () => {
        clear()
        if (el === card.current) animate(el)
      }
      cancelEnd = afterAnimations(el, own(el), done)
      turn.observe(el, { childList: true, subtree: true, characterData: true })
      stop.current = clear
    }
    /**
     * A flow's first card, when it opens on the picker: the step rises as the dialog opens. The
     * dialog shows after this layout pass, so the wait starts with the card's first animation.
     */
    function open(next: HTMLElement) {
      next.dataset.phase = "open"
      const done = () => {
        delete next.dataset.phase
        stop.current = null
        if (next === card.current) animate(next)
      }
      let cancel = () => {}
      const shown = () => {
        cancel = afterAnimations(next, (t) => own(next)(t) || steps(next)(t), done)
      }
      next.addEventListener("animationstart", shown, { once: true })
      stop.current = () => {
        next.removeEventListener("animationstart", shown)
        cancel()
        delete next.dataset.phase
        stop.current = null
      }
    }
    function swap(prev: HTMLElement, next: HTMLElement, from: { w: number; h: number }) {
      let cancel = () => {}
      const enterDelay = (delay: string) => {
        for (const child of Array.from(next.children))
          (child as HTMLElement).style.animationDelay = delay
      }
      const unsize = () => {
        next.style.transition = ""
        next.style.width = ""
        next.style.height = ""
        next.style.overflow = ""
      }
      // The card keeps its measured height until the step has entered; a change meanwhile eases after.
      const finish = () => {
        delete next.dataset.phase
        enterDelay("")
        stop.current = null
        next.style.transition = ""
        next.style.width = ""
        next.style.overflow = ""
        if (next === card.current) animate(next)
        else next.style.height = ""
      }
      const enter = (height: number) => {
        next.style.transition = ""
        next.style.width = ""
        // Clips the step to the card while the card's shadow stays.
        next.style.overflow = "hidden"
        next.style.height = `${height}px`
        next.dataset.phase = "enter"
        cancel = afterAnimations(next, steps(next), finish)
      }
      const resize = () => {
        prev.remove()
        next.style.display = ""
        next.dataset.phase = "resize"
        const to = layoutSize(next)
        size.current = to
        if (Math.abs(to.w - from.w) <= 1 && Math.abs(to.h - from.h) <= 1) return enter(to.h)
        next.style.overflow = "hidden"
        next.style.width = `${from.w}px`
        next.style.height = `${from.h}px`
        void next.offsetHeight
        const ms = resizeMs(next)
        next.style.transition = `height ${ms}ms ${EASE}, width ${ms}ms ${EASE}`
        next.style.width = `${to.w}px`
        next.style.height = `${to.h}px`
        // The step starts entering part way through the resize; the card settles once both end.
        enterDelay(`${ms * ENTER_AT}ms`)
        next.dataset.phase = "enter"
        cancel = afterAnimations(next, (t) => own(next)(t) || steps(next)(t), finish)
      }
      if (next.dataset.dir) prev.dataset.dir = next.dataset.dir
      else delete prev.dataset.dir
      // A finished entrance left its own inline `none`; the leave needs the rule's animation.
      for (const child of Array.from(prev.children)) (child as HTMLElement).style.animation = ""
      prev.setAttribute("inert", "")
      prev.setAttribute("aria-hidden", "true")
      prev.dataset.phase = "leave"
      next.style.display = "none"
      next.before(prev)
      cancel = afterAnimations(prev, steps(prev), resize)
      stop.current = () => {
        cancel()
        prev.remove()
        next.style.display = ""
        unsize()
        enterDelay("")
        delete next.dataset.phase
        stop.current = null
      }
    }
    if (!enabled) return
    // A leaving ghost is inert; the live card is the one React rendered.
    const next =
      dialog.current?.querySelector<HTMLElement>(":scope > .ww-modal:not([inert])") ?? null
    if (next === card.current) return
    const prev = card.current
    const from = size.current
    stop.current?.()
    detach.current?.()
    detach.current = null
    card.current = next
    if (!next) return
    if (prev && from && !prev.isConnected && !reducedMotion()) swap(prev, next, from)
    else {
      // A first card plays the dialog's open animation, which a sideways direction would cancel.
      if (!prev && next.dataset.dir !== "up") delete next.dataset.dir
      animate(next)
      if (!prev && next.dataset.dir === "up" && !reducedMotion()) open(next)
    }
    if (typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(() => {
      if (!stop.current) animate(next)
    })
    observer.observe(next)
    detach.current = () => observer.disconnect()
  }, [dialog, enabled])
  /** Forgets the card in view: the overlay closed, so the next card is a first one. */
  const reset = useCallback(() => {
    detach.current?.()
    detach.current = null
    stop.current?.()
    card.current = null
    size.current = null
  }, [])
  useDomLayoutEffect(() => {
    if (auto) sync()
  })
  useDomLayoutEffect(() => reset, [reset])
  return { sync, reset }
}

/** The page's sheet overlay, as a sequence hosted on it sees it. */
type SheetHost = {
  /** The overlay, once it is open. */
  node: HTMLDialogElement | null
  setClose: StepsHost["setClose"]
  sync: () => void
  /** Counts a mounted sequence, and returns its release. */
  mount: () => () => void
  /** Names the overlay after the sequence it shows, until that sequence goes. */
  setLabel: (label: string | undefined) => void
}
const HostContext = createContext<SheetHost | null>(null)

/**
 * The page's one sheet overlay. A hosted sequence anywhere under it renders its cards into it, so
 * the overlay stays up while one screen's sheet gives way to another's, and the cards swap as steps.
 * `pending` is the card shown while a sheet is asked for and no sequence has mounted one. `label`
 * names the overlay until a hosted sequence names it after itself.
 */
export function ModalHost({
  label,
  pending,
  children,
}: {
  label: string
  pending?: ReactNode
  children: ReactNode
}) {
  const dialog = useRef<HTMLDialogElement | null>(null)
  const [node, setNode] = useState<HTMLDialogElement | null>(null)
  const [mounted, setMounted] = useState(0)
  const [hostedLabel, setLabel] = useState<string>()
  const { sync, reset } = useCardSteps(dialog, true, false)
  const close = useRef<(() => void) | undefined>(undefined)
  const [closable, setClosable] = useState(false)
  const setClose = useCallback((next: (() => void) | undefined) => {
    close.current = next
    setClosable(!!next)
  }, [])
  const mount = useCallback(() => {
    setMounted((n) => n + 1)
    return () => setMounted((n) => n - 1)
  }, [])
  const host = useMemo<SheetHost>(
    () => ({ node, setClose, sync, mount, setLabel }),
    [node, setClose, sync, mount],
  )
  const waiting = mounted === 0 && pending !== undefined && pending !== null && pending !== false
  const open = mounted > 0 || waiting
  useDomLayoutEffect(() => {
    setNode(open ? dialog.current : null)
    if (!open) reset()
  }, [open, reset])
  const steps = useMemo<StepsHost>(() => ({ dir: "fwd", setClose, sync }), [setClose, sync])
  return (
    <HostContext.Provider value={host}>
      {children}
      {open && (
        <ModalFrame
          label={hostedLabel ?? label}
          frameRef={dialog}
          onClose={closable ? () => close.current?.() : undefined}
        >
          {waiting && <StepsContext.Provider value={steps}>{pending}</StepsContext.Provider>}
        </ModalFrame>
      )}
    </HostContext.Provider>
  )
}

/** A sequence's cards, rendered into the page's overlay. */
function Hosted({
  host,
  label,
  steps,
  card,
  onClose,
  children,
}: {
  host: SheetHost
  /** The overlay's name while this sequence shows; without it, the host's own. */
  label?: string
  /** The sequence's cards are `Modal` steps; without it they are cards of their own, as under `ModalFrame`. */
  steps?: StepsHost
  /** What a card of the sequence's own puts on itself to swap as a step. */
  card?: HostedCard
  onClose?: () => void
  children: ReactNode
}) {
  const { mount, setClose, setLabel, sync, node } = host
  useDomLayoutEffect(() => mount(), [mount])
  useDomLayoutEffect(() => {
    if (label === undefined) return
    setLabel(label)
    return () => setLabel(undefined)
  }, [label, setLabel])
  useDomLayoutEffect(() => {
    if (steps) return
    setClose(onClose)
    sync()
  })
  if (!node) return null
  return createPortal(
    <FrameContext.Provider value={true}>
      <CardContext.Provider value={card ?? null}>
        <StepsContext.Provider value={steps ?? null}>{children}</StepsContext.Provider>
      </CardContext.Provider>
    </FrameContext.Provider>,
    node,
  )
}

type HostedCard = { className?: string; dir?: StepDir }
const CardContext = createContext<HostedCard | null>(null)
/** The class and `data-dir` a card of a `HostedFrame` takes, so the page's overlay swaps it as a step. */
export const useHostedCard = () => useContext(CardContext)

/**
 * A sheet sequence whose cards are its own, as under `ModalFrame`, on the page's overlay where
 * there is one.
 */
export function HostedFrame({
  label,
  className,
  dir,
  onClose,
  children,
}: {
  label?: string
  /** Added to each card on the page's overlay. */
  className?: string
  /** The direction the current card swapped in from. */
  dir?: StepDir
  onClose?: () => void
  children: ReactNode
}) {
  const host = useContext(HostContext)
  const card = useMemo<HostedCard>(() => ({ className, dir }), [className, dir])
  if (!host)
    return (
      <ModalFrame label={label} onClose={onClose}>
        {children}
      </ModalFrame>
    )
  return (
    <Hosted host={host} label={label} card={card} onClose={onClose}>
      {children}
    </Hosted>
  )
}

/**
 * One overlay for a flow whose steps are sheets: a `Modal` rendered directly inside becomes the
 * overlay's card, so steps swap in place. The current step's onClose is the overlay's.
 */
export function ModalSteps({
  hosted = false,
  ...props
}: StepsProps & {
  /** On the page's overlay, where there is one: its steps swap with whatever sheet was up. */
  hosted?: boolean
}) {
  const host = useContext(HostContext)
  return hosted && host ? <HostedSteps host={host} {...props} /> : <OwnSteps {...props} />
}

type StepsProps = {
  label: string
  /** Added to every step's card. */
  className?: string
  /** The direction the current step swapped in from. */
  dir?: StepDir
  animateHeight?: boolean
  onAnimationEnd?: AnimationEventHandler<HTMLElement>
  children: ReactNode
}

function HostedSteps({ host, label, className, dir, children }: StepsProps & { host: SheetHost }) {
  const { setClose, sync } = host
  const steps = useMemo<StepsHost>(
    () => ({ className, dir, setClose, sync }),
    [className, dir, setClose, sync],
  )
  return (
    <Hosted host={host} label={label} steps={steps}>
      {children}
    </Hosted>
  )
}

function OwnSteps({
  label,
  className,
  dir,
  animateHeight = false,
  onAnimationEnd,
  children,
}: StepsProps) {
  const dialog = useRef<HTMLDialogElement | null>(null)
  const { sync } = useCardSteps(dialog, animateHeight)
  const close = useRef<(() => void) | undefined>(undefined)
  const [closable, setClosable] = useState(false)
  const host = useMemo<StepsHost>(
    () => ({
      className,
      dir,
      setClose: (next) => {
        close.current = next
        setClosable(!!next)
      },
      sync,
    }),
    [className, dir, sync],
  )
  return (
    <ModalFrame
      label={label}
      frameRef={dialog}
      onClose={closable ? () => close.current?.() : undefined}
      onAnimationEnd={onAnimationEnd}
    >
      <StepsContext.Provider value={host}>{children}</StepsContext.Provider>
    </ModalFrame>
  )
}

type ModalProps = Parameters<typeof ModalCard>[0]

/**
 * Shared flow sheet. Callers omit onClose while an operation must finish through its own controls.
 * Create and bare variants keep caller-owned content and existing specialized scroll containers.
 * A sheet given a `step` outside `ModalSteps` is its own steps: when the step changes, its content
 * swaps as the deposit and withdrawal flows' steps do.
 */
export function Modal(props: ModalProps) {
  const steps = useContext(StepsContext)
  if (steps || props.step === undefined) return <ModalCard {...props} />
  return (
    <ModalSteps
      label={props.label ?? props.title ?? ""}
      className={flowStyles.stepped}
      animateHeight
      onAnimationEnd={settleStep}
    >
      <ModalCard {...props} />
    </ModalSteps>
  )
}

function ModalCard({
  title,
  label,
  onBack,
  onClose,
  closeOnBackdrop = true,
  className,
  variant,
  role = "dialog",
  step,
  stepDepth = 0,
  children,
}: {
  title?: string
  label?: string
  onBack?: () => void
  onClose?: () => void
  /** As `ModalFrame`'s; ignored inside `ModalSteps`, whose frame closes on a click outside. */
  closeOnBackdrop?: boolean
  className?: string
  variant?: "create" | "bare" | "page"
  role?: "dialog" | "alertdialog"
  /** The sheet's own step: inside `ModalSteps`, a new step is a new card, swapped in by depth. */
  step?: string
  stepDepth?: number
  children: ReactNode
}) {
  const steps = useContext(StepsContext)
  const stepDir = useStepDir(step ?? "", stepDepth)
  useDomLayoutEffect(() => {
    steps?.setClose(onClose)
  })
  // A new step is a new card, keyed below; the host sees it only when told.
  useDomLayoutEffect(() => {
    steps?.sync()
  }, [steps, step])
  const card = (
    <div
      key={steps ? step : undefined}
      data-dir={(steps && (stepDir || steps.dir)) || undefined}
      tabIndex={-1}
      onClick={(e: MouseEvent) => e.stopPropagation()}
      className={[
        "ww-modal",
        variant === "create" && "ww-modal--create",
        variant === "page" && "ww-modal--page",
        className,
        steps?.className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {variant === "create" && onBack && (
        <div className="ww-modal__back">
          <TopNavIconButton icon="chevron-left" ariaLabel="Back" onClick={onBack} />
        </div>
      )}
      {variant === "create" && onClose && (
        <div className="ww-modal__close">
          <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />
        </div>
      )}
      {(variant === undefined || variant === "page") && (title || onBack || onClose) && (
        <div className="ww-modal__head">
          <span className="ww-modal__head-slot">
            {onBack && <TopNavIconButton icon="chevron-left" ariaLabel="Back" onClick={onBack} />}
          </span>
          <span className="ww-modal__head-title">
            {title && (
              <GradientText size={24} weight={700}>
                {title}
              </GradientText>
            )}
          </span>
          <span className="ww-modal__head-slot">
            {onClose && <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />}
          </span>
        </div>
      )}
      <StepsContext.Provider value={null}>{children}</StepsContext.Provider>
    </div>
  )
  if (steps) return card
  return (
    <ModalFrame
      label={label ?? title}
      role={role}
      onClose={onClose}
      closeOnBackdrop={closeOnBackdrop}
      overlayClassName={variant === "page" ? "ww-modal-overlay--page" : undefined}
    >
      {card}
    </ModalFrame>
  )
}

/** Large centered modal with a fixed header and footer. */
export function PageModal({
  title,
  onClose,
  footer,
  children,
  fitContent = false,
}: {
  title: string
  onClose: () => void
  footer?: ReactNode
  children: ReactNode
  fitContent?: boolean
}) {
  return (
    <Modal
      title={title}
      onClose={onClose}
      variant="page"
      className={fitContent ? "ww-modal--page-fit" : undefined}
    >
      <div className="ww-page-modal__content">{children}</div>
      {footer && <div className="ww-page-modal__footer">{footer}</div>}
    </Modal>
  )
}

export function PageModalPanel({
  children,
  className,
  scrollable = true,
}: {
  children: ReactNode
  className?: string
  scrollable?: boolean
}) {
  return (
    <div
      className={
        scrollable
          ? "ww-page-modal__surface"
          : "ww-page-modal__surface ww-page-modal__surface--fixed"
      }
    >
      <div className="ww-page-modal__scroll">
        <div className={["ww-page-modal__panel", className].filter(Boolean).join(" ")}>
          {children}
        </div>
      </div>
    </div>
  )
}
