import { Glass } from "@samasante/liquid-glass"
import { useRef, useState, type PointerEvent, type ReactNode, type TouchEvent } from "react"
import { Icon } from "./Icon"

export interface TabConfig {
  name: string
  label: string
  icon: string
  badge?: ReactNode
}

export interface TabBarProps {
  tabs: TabConfig[]
  activeTab: string
  onTabChange?: (name: string, change: { replace: boolean }) => boolean | void
  gap?: number
  docked?: boolean
  className?: string
}

const INDICATOR_OPTICS = { frost: 2, strength: 0.08, dispersion: 0.5 }

const LENS_OVERHANG = 3
const BAR_SIDE_PAD = 4 + LENS_OVERHANG

const reducedMotion = () => !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches

const vibrate = () => {
  if ("vibrate" in navigator) navigator.vibrate(10)
}

const isIOS = () =>
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)

const SWITCH_SPAN = 6
const makeSwitch = (input: HTMLInputElement | null) => input?.setAttribute("switch", "")

export function TabBar({
  tabs,
  activeTab,
  onTabChange,
  gap,
  docked = false,
  className,
}: TabBarProps) {
  const Bar = docked ? "div" : Glass
  const n = tabs.length
  const space = gap === undefined ? "var(--zkm-tab-gap)" : `${gap}px`
  const activeIndex = tabs.findIndex((t) => t.name === activeTab)
  const pressed = useRef<number | null>(null)
  const dragged = useRef(false)
  const touched = useRef(false)
  const held = useRef<{
    input: HTMLInputElement
    index: number | null
    left: number
    jump: number
    jumped: boolean
  } | null>(null)
  const [switches, setSwitches] = useState(0)
  const ios = isIOS()
  const release = (e: PointerEvent) => {
    if (e.isPrimary) pressed.current = null
  }
  const switchTo = (name: string, replace: boolean) => {
    if (!onTabChange) return false
    const accepted = onTabChange(name, { replace }) !== false
    return accepted && name !== activeTab && !reducedMotion()
  }
  const buzz = () => {
    const h = held.current
    if (!h) return vibrate()
    h.jumped = !h.jumped
    h.input.style.left = `${h.left - (h.jumped ? h.jump : 0)}px`
    h.input.getBoundingClientRect()
  }
  const endTouch = (e: TouchEvent<HTMLElement>) => {
    const h = held.current
    if (!h || e.target !== h.input) return
    held.current = null
    h.input.style.cssText = ""
    if (e.type === "touchend") {
      const touch = e.changedTouches[0]
      const index = tabAt(e.currentTarget, touch.clientX, touch.clientY)
      const tapped = !dragged.current && index !== null && index >= 0 && index === h.index
      if (tapped && switchTo(tabs[index].name, false)) return
      e.preventDefault()
    }
    h.input.disabled = true
    setSwitches((n) => n + 1)
  }
  const tabAt = (bar: HTMLElement, x: number, y: number) => {
    const box = bar.getBoundingClientRect()
    const middle = box.top + box.height / 2
    if (Math.abs(y - middle) > box.height) return null
    const hit = document.elementFromPoint(x, middle)
    if (!hit || !bar.contains(hit)) return null
    return [...bar.querySelectorAll(".zkm-tab-bar__tab")].findIndex((t) => t.contains(hit))
  }
  return (
    <Bar
      className={["zkm-tab-bar", docked && "zkm-tab-bar--docked", className]
        .filter(Boolean)
        .join(" ")}
      style={{ display: "flex", gap: space }}
      onPointerDown={(e) => {
        touched.current = e.pointerType === "touch"
        if (!e.isPrimary) return
        pressed.current = e.button === 0 ? tabAt(e.currentTarget, e.clientX, e.clientY) : null
        dragged.current = false
        held.current = null
        const input = touched.current && e.target instanceof HTMLInputElement ? e.target : null
        if (!input) return
        const width = SWITCH_SPAN * e.currentTarget.getBoundingClientRect().width
        const left = e.clientX - input.parentElement!.getBoundingClientRect().left - width / 4
        input.checked = false
        Object.assign(input.style, {
          pointerEvents: "none",
          width: `${width}px`,
          left: `${left}px`,
        })
        held.current = { input, index: pressed.current, left, jump: width / 2, jumped: false }
      }}
      onPointerMove={(e) => {
        if (!e.isPrimary || pressed.current === null) return
        const index = tabAt(e.currentTarget, e.clientX, e.clientY)
        if (index === null) pressed.current = null
        if (index === null || index < 0 || index === pressed.current) return
        pressed.current = index
        if (switchTo(tabs[index].name, dragged.current)) buzz()
        dragged.current = true
      }}
      onPointerUp={release}
      onPointerCancel={release}
      onPointerLeave={release}
      onTouchEnd={endTouch}
      onTouchCancel={endTouch}
    >
      {!docked && activeIndex >= 0 && (
        <Glass
          className="zkm-tab-bar__indicator"
          aria-hidden
          optics={INDICATOR_OPTICS}
          style={{
            position: "absolute",
            left: `${BAR_SIDE_PAD - LENS_OVERHANG}px`,
            width: `calc((100% - ${2 * BAR_SIDE_PAD}px - ${n - 1} * ${space}) / ${n} + ${
              2 * LENS_OVERHANG
            }px)`,
            transform: `translateX(calc(${activeIndex} * (100% + ${space} - ${
              2 * LENS_OVERHANG
            }px)))`,
          }}
        />
      )}
      {tabs.map((t) => {
        const active = t.name === activeTab
        return (
          <button
            key={t.name}
            type="button"
            className={`zkm-btn-reset zkm-tab-bar__tab${active ? " zkm-tab-bar__tab--active" : ""}`}
            onClick={(e) => {
              const tap = e.detail > 0
              if (tap && dragged.current) return
              if (switchTo(t.name, false) && tap) vibrate()
            }}
            aria-current={active ? "page" : undefined}
          >
            <span className="zkm-tab-bar__icon">
              <Icon name={t.icon} size={22} />
            </span>
            <span className="zkm-tab-bar__label">{t.label}</span>
            {t.badge && <span className="zkm-tab-bar__badge">{t.badge}</span>}
            {ios && (
              <span className="zkm-tab-bar__haptic" aria-hidden>
                <input
                  key={switches}
                  ref={makeSwitch}
                  type="checkbox"
                  tabIndex={-1}
                  onClick={(e) => {
                    if (touched.current) e.stopPropagation()
                  }}
                />
              </span>
            )}
          </button>
        )
      })}
    </Bar>
  )
}

export function TabBarShell({ tabs, activeTab, onTabChange, gap, className }: TabBarProps) {
  return (
    <div className={["zkm-tab-shell", className].filter(Boolean).join(" ")}>
      <div className="zkm-tab-shell__halo" />
      <TabBar tabs={tabs} activeTab={activeTab} onTabChange={onTabChange} gap={gap} />
    </div>
  )
}
