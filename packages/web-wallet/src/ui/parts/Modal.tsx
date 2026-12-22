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
import { TopNavIconButton } from "@obsidion/web-ds"
import { afterAnimations } from "./afterAnimations"
import { revealFocusedField, typingIn, useKeyboardInset } from "./keyboardInset"
import { settleStep, useStepDir, type StepDir } from "./flow/useFlowSteps"
import flowStyles from "./flow/flow.module.css"
import { SheetHeader } from "./SheetHeader/SheetHeader"
import { useDomEffect, useDomLayoutEffect } from "./useDomEffect"
import { useDialogLayers, type DialogLayers } from "../../app/dialogLayers"
import { useSheetAttention } from "./AttentionProvider/AttentionProvider"

type ModalLifecycle = { suspend: () => void; resume: () => void }
const SuspensionContext = createContext<{
  suspended: boolean
  register: (modal: ModalLifecycle) => () => void
} | null>(null)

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
    const stack = [...modals.current]
    if (suspended) stack.reverse().forEach((modal) => modal.suspend())
    else stack.forEach((modal) => modal.resume())
  }, [suspended])
  const value = useMemo(() => ({ suspended, register }), [suspended, register])
  return <SuspensionContext.Provider value={value}>{children}</SuspensionContext.Provider>
}

function present(dialog: HTMLDialogElement, layers: DialogLayers) {
  const nonModal = layers.nonModal.get()
  dialog.setAttribute("aria-modal", String(!nonModal))
  if (nonModal) dialog.show()
  else dialog.showModal()
}

function inPlace(dialog: HTMLDialogElement, open: () => void) {
  open()
  for (const animation of dialog.getAnimations?.({ subtree: true }) ?? []) {
    if (animation.effect?.getTiming().iterations !== Infinity) animation.finish()
  }
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

function focusDialog(dialog: HTMLDialogElement, options?: FocusOptions) {
  const requested = dialog.querySelector<HTMLElement>("[data-autofocus], .ww-autofocus input")
  if (requested && requested.closest("dialog") === dialog && !requested.matches(":disabled")) {
    requested.focus(options)
    if (document.activeElement === requested) return
  }
  const card = dialog.querySelector<HTMLElement>(":scope > .ww-modal")
  ;(card ?? dialog).focus(options)
}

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

function playClosing(dialog: HTMLDialogElement) {
  if (reducedMotion() || typeof dialog.showPopover !== "function") return
  const ghost = dialog.cloneNode(true) as HTMLDialogElement
  const scrolled: [number, number][] = []
  dialog.querySelectorAll("*").forEach((el, i) => {
    if (el.scrollTop > 0) scrolled.push([i, el.scrollTop])
  })
  const shown = new Set(document.querySelectorAll("dialog.ww-modal-overlay[open]"))
  queueMicrotask(() => {
    if (dialog.isConnected) return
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
      if (destination?.isConnected) destination.focus({ preventScroll: true })
      else if (
        opener.current instanceof HTMLElement &&
        opener.current.isConnected &&
        (document.activeElement === document.body || dialog?.contains(document.activeElement))
      )
        opener.current.focus({ preventScroll: true })
    }
  }, [])
  useDomEffect(() => {
    const dialog = overlay.current
    if (!dialog?.isConnected || closing.current) return
    opener.current = document.activeElement
    opened.current = true
    let returnFocus: HTMLElement | null = null
    let lowered = false
    const lifecycle: ModalLifecycle = {
      suspend() {
        paused.current = true
        if (!dialog.open) return
        const focused = document.activeElement
        returnFocus = focused instanceof HTMLElement && dialog.contains(focused) ? focused : null
        cleanupCloseEvents.current += 1
        dialog.close()
        dialog.setAttribute("aria-modal", "false")
        inPlace(dialog, () => dialog.show())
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
  closeOnBackdrop?: boolean
  overlayClassName?: string
  frameRef?: RefObject<HTMLDialogElement | null>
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
  const press = useRef<{ target: EventTarget; typing: boolean } | null>(null)
  useDomLayoutEffect(() => {
    const dialog = overlay.current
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
      (item) =>
        !item.closest("[hidden], [inert]") &&
        item.closest("dialog") === dialog &&
        item.checkVisibility(),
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
        onMouseDown={(e) => e.stopPropagation()}
        onPointerDown={(e) => {
          press.current = { target: e.target, typing: typingIn(e.currentTarget) }
        }}
        onClick={(e) => {
          if (e.target !== e.currentTarget) return
          const started = press.current
          press.current = null
          const dialog = e.currentTarget
          if (!started?.typing || started.target === dialog) {
            if (closeOnBackdrop) onClose?.()
            return
          }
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

type StepsHost = {
  className?: string
  dir?: StepDir
  setClose: (close: (() => void) | undefined) => void
  sync: () => void
}
const StepsContext = createContext<StepsHost | null>(null)

const EASE = "var(--flow-ease, cubic-bezier(0.16, 1, 0.3, 1))"
const HEIGHT_TRANSITION = `height 0.2s ${EASE}`
const resizeMs = (el: HTMLElement) => {
  const value = getComputedStyle(el).getPropertyValue("--flow-resize").trim()
  const n = parseFloat(value)
  if (!Number.isFinite(n)) return 264
  return value.endsWith("ms") ? n : value.endsWith("s") ? n * 1000 : n
}
const ENTER_AT = 0.5
const own = (card: Element) => (target: Element) => target === card
const steps = (card: Element) => (target: Element) => target.parentElement === card

const layoutSize = (el: HTMLElement) => {
  const style = getComputedStyle(el)
  return { w: parseFloat(style.width), h: parseFloat(style.height) }
}

const reducedMotion = () => !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches

function useCardSteps(dialog: RefObject<HTMLDialogElement | null>, enabled: boolean, auto = true) {
  const card = useRef<HTMLElement | null>(null)
  const size = useRef<{ w: number; h: number } | null>(null)
  const detach = useRef<(() => void) | null>(null)
  const stop = useRef<(() => void) | null>(null)
  const sync = useCallback(() => {
    function animate(el: HTMLElement): void {
      if (stop.current) return
      const prev = size.current?.h ?? null
      el.style.height = ""
      const measured = layoutSize(el)
      const next = measured.h || 0
      size.current = next ? measured : null
      if (prev === null || !next || Math.abs(next - prev) <= 1) return
      if (typingIn(el)) return
      if (reducedMotion()) return
      el.dataset.resizing = ""
      el.style.overflow = "hidden"
      el.style.height = `${prev}px`
      void el.offsetHeight
      el.style.transition = HEIGHT_TRANSITION
      el.style.height = `${next}px`
      let cancelEnd = () => {}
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
      const done = () => {
        clear()
        if (el === card.current) animate(el)
      }
      cancelEnd = afterAnimations(el, own(el), done)
      turn.observe(el, { childList: true, subtree: true, characterData: true })
      stop.current = clear
    }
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
        enterDelay(`${ms * ENTER_AT}ms`)
        next.dataset.phase = "enter"
        cancel = afterAnimations(next, (t) => own(next)(t) || steps(next)(t), finish)
      }
      if (next.dataset.dir) prev.dataset.dir = next.dataset.dir
      else delete prev.dataset.dir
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

type SheetHost = {
  node: HTMLDialogElement | null
  setClose: StepsHost["setClose"]
  sync: () => void
  mount: () => () => void
  setLabel: (label: string | undefined) => void
}
const HostContext = createContext<SheetHost | null>(null)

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

function Hosted({
  host,
  label,
  steps,
  card,
  onClose,
  children,
}: {
  host: SheetHost
  label?: string
  steps?: StepsHost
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
export const useHostedCard = () => useContext(CardContext)

export function HostedFrame({
  label,
  className,
  dir,
  onClose,
  children,
}: {
  label?: string
  className?: string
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

export function ModalSteps({
  hosted = false,
  ...props
}: StepsProps & {
  hosted?: boolean
}) {
  const host = useContext(HostContext)
  return hosted && host ? <HostedSteps host={host} {...props} /> : <OwnSteps {...props} />
}

type StepsProps = {
  label: string
  className?: string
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
  closeOnBackdrop?: boolean
  className?: string
  variant?: "create" | "bare" | "page"
  role?: "dialog" | "alertdialog"
  step?: string
  stepDepth?: number
  children: ReactNode
}) {
  const steps = useContext(StepsContext)
  const stepDir = useStepDir(step ?? "", stepDepth)
  useDomLayoutEffect(() => {
    steps?.setClose(onClose)
  })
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
          <TopNavIconButton variant="sheet" icon="arrow-left" ariaLabel="Back" onClick={onBack} />
        </div>
      )}
      {variant === "create" && onClose && (
        <div className="ww-modal__close">
          <TopNavIconButton variant="sheet" icon="x" ariaLabel="Close" onClick={onClose} />
        </div>
      )}
      {(variant === undefined || variant === "page") && (title || onBack || onClose) && (
        <SheetHeader className="ww-modal__head" title={title} onBack={onBack} onClose={onClose} />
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
