import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  Fragment,
  type ReactNode,
  type Ref,
  type KeyboardEvent,
} from "react"
import { createPortal } from "react-dom"
import { Icon } from "./Icon"

export interface ActionMenuAction {
  title: string
  actionStyle?: "neutral" | "gradient" | "danger"
  icon?: string
  onClick?: () => void
  disabled?: boolean
  separatorBefore?: boolean
}

export interface ActionMenuTriggerProps {
  "ref": Ref<HTMLButtonElement>
  "aria-haspopup": "menu"
  "aria-expanded": boolean
  "aria-controls": string | undefined
  "onClick": () => void
  "onKeyDown": (event: KeyboardEvent<HTMLButtonElement>) => void
}

interface MenuPosition {
  left: number
  top: number
}

export function ActionMenu({
  label,
  actions,
  renderTrigger,
}: {
  label: string
  actions: ActionMenuAction[]
  renderTrigger: (props: ActionMenuTriggerProps) => ReactNode
}) {
  const [isOpen, setOpen] = useState(false)
  const [position, setPosition] = useState<MenuPosition | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const focusLast = useRef(false)
  const menuId = useId()

  const place = useCallback(() => {
    const trigger = triggerRef.current
    const menu = menuRef.current
    if (!trigger || !menu) return
    const rect = trigger.getBoundingClientRect()
    if (
      rect.bottom < 0 ||
      rect.top > window.innerHeight ||
      rect.right < 0 ||
      rect.left > window.innerWidth
    ) {
      setOpen(false)
      return
    }
    const { width, height } = menu.getBoundingClientRect()
    const below = rect.bottom + 6
    const above = rect.top - height - 6
    const preferredTop = below + height <= window.innerHeight - 8 ? below : above
    const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8))
    const top = Math.max(8, Math.min(preferredTop, window.innerHeight - height - 8))
    setPosition((current) =>
      current?.left === left && current.top === top ? current : { left, top },
    )
  }, [])

  useLayoutEffect(() => {
    if (isOpen) place()
    else setPosition(null)
  }, [isOpen, actions, place])

  const ready = isOpen && position !== null
  useEffect(() => {
    if (!ready) return
    let frame = 0
    const schedulePlace = (event?: Event) => {
      if (event?.target instanceof Element && !event.target.contains(triggerRef.current)) return
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        place()
      })
    }
    const items = menuRef.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")
    items?.[focusLast.current ? items.length - 1 : 0]?.focus({ preventScroll: true })
    const dismiss = (event: PointerEvent) => {
      const target = event.target as Node
      if (!menuRef.current?.contains(target) && !triggerRef.current?.contains(target))
        setOpen(false)
    }
    const observer =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver((entries) => {
            if (!entries[0]?.isIntersecting) setOpen(false)
          })
    const sizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => schedulePlace())
    if (triggerRef.current) observer?.observe(triggerRef.current)
    if (menuRef.current) sizeObserver?.observe(menuRef.current)
    document.addEventListener("pointerdown", dismiss)
    window.addEventListener("scroll", schedulePlace, { capture: true, passive: true })
    window.addEventListener("resize", schedulePlace)
    return () => {
      cancelAnimationFrame(frame)
      observer?.disconnect()
      sizeObserver?.disconnect()
      document.removeEventListener("pointerdown", dismiss)
      window.removeEventListener("scroll", schedulePlace, true)
      window.removeEventListener("resize", schedulePlace)
    }
  }, [ready, place])

  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" || event.key === "Tab") {
      if (event.key === "Escape") event.preventDefault()
      setOpen(false)
      triggerRef.current?.focus({ preventScroll: true })
      return
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [],
    )
    if (!items.length) return
    event.preventDefault()
    const index = items.indexOf(document.activeElement as HTMLButtonElement)
    items[(index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length].focus({
      preventScroll: true,
    })
  }

  return (
    <>
      {renderTrigger({
        "ref": triggerRef,
        "aria-haspopup": "menu",
        "aria-expanded": isOpen,
        "aria-controls": isOpen ? menuId : undefined,
        "onClick": () => {
          focusLast.current = false
          setOpen((open) => !open)
        },
        "onKeyDown": (event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
          event.preventDefault()
          focusLast.current = event.key === "ArrowUp"
          setOpen(true)
        },
      })}
      {isOpen &&
        createPortal(
          <div
            ref={menuRef}
            id={menuId}
            className="zkm-activity-row__menu"
            style={position ?? { visibility: "hidden" }}
            role="menu"
            aria-label={label}
            onKeyDown={onMenuKeyDown}
            onBlur={(event) => {
              if (
                event.relatedTarget &&
                !event.currentTarget.contains(event.relatedTarget) &&
                !triggerRef.current?.contains(event.relatedTarget)
              )
                setOpen(false)
            }}
          >
            {actions.map((action) => (
              <Fragment key={action.title}>
                {action.separatorBefore && <hr className="zkm-action-menu__separator" />}
                <button
                  type="button"
                  role="menuitem"
                  className="zkm-btn-reset zkm-activity-row__menu-item"
                  data-tone={action.actionStyle}
                  disabled={action.disabled}
                  onClick={() => {
                    setOpen(false)
                    triggerRef.current?.focus({ preventScroll: true })
                    action.onClick?.()
                  }}
                >
                  {action.icon && <Icon name={action.icon} size={17} />}
                  <span>{action.title}</span>
                </button>
              </Fragment>
            ))}
          </div>,
          document.body,
        )}
    </>
  )
}
