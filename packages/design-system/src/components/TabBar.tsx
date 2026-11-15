import { Glass } from "@samasante/liquid-glass"
import { useRef, type PointerEvent } from "react"
import { Icon } from "./Icon"

export interface TabConfig {
  name: string
  label: string
  /** Icon name — the app uses "home", "send", "history-clock", "payments-arrows", "person", "receive". */
  icon: string
}

export interface TabBarProps {
  tabs: TabConfig[]
  activeTab: string
  /** `replace` is set for each switch after the first in one drag, so a router replaces that entry rather than pushing. */
  onTabChange?: (name: string, change: { replace: boolean }) => void
  /** Space between tabs, px. */
  gap?: number
  className?: string
}

/** Optics for the sliding active-tab lens: thin frost, gentle bend, strong RGB split. */
const INDICATOR_OPTICS = { frost: 2, strength: 0.08, dispersion: 0.5 }

/** Horizontal overhang of the lens past the active tab cell, per side. */
const LENS_OVERHANG = 3
/** Bar side padding budgets for the overhang; must match .zkm-tab-bar's side padding. */
const BAR_SIDE_PAD = 4 + LENS_OVERHANG

/**
 * Bottom pill tab bar with a sliding liquid-glass indicator. 63px capsule
 * chrome; both the bar and the indicator are live glass (@samasante/liquid-glass):
 * Chrome/Edge bend the backdrop, Safari/Firefox get frost + tint + edge light.
 * Pressing and dragging along the bar switches to each tab the pointer enters.
 */
export function TabBar({ tabs, activeTab, onTabChange, gap = 16, className }: TabBarProps) {
  const n = tabs.length
  const activeIndex = tabs.findIndex((t) => t.name === activeTab)
  /** Last tab the pressed primary pointer was on (-1 if it pressed between tabs); null when not pressed. */
  const pressed = useRef<number | null>(null)
  /** The last press switched tabs, so its release is not a tap. */
  const dragged = useRef(false)
  const release = (e: PointerEvent) => {
    if (e.isPrimary) pressed.current = null
  }
  /** Tab level with the pointer (-1 in a gap); null once it is off the bar or something covers the bar. */
  const tabAt = (e: PointerEvent<HTMLElement>) => {
    const bar = e.currentTarget.getBoundingClientRect()
    const middle = bar.top + bar.height / 2
    if (Math.abs(e.clientY - middle) > bar.height) return null
    const hit = document.elementFromPoint(e.clientX, middle)
    if (!hit || !e.currentTarget.contains(hit)) return null
    return [...e.currentTarget.querySelectorAll(".zkm-tab-bar__tab")].findIndex((t) =>
      t.contains(hit),
    )
  }
  // Glass pins display:inline-block inline, so the flex layout must come through the style prop.
  return (
    <Glass
      className={["zkm-tab-bar", className].filter(Boolean).join(" ")}
      style={{ display: "flex", gap }}
      onPointerDown={(e) => {
        if (!e.isPrimary) return
        pressed.current = e.button === 0 ? tabAt(e) : null
        dragged.current = false
      }}
      onPointerMove={(e) => {
        if (!e.isPrimary || pressed.current === null) return
        const index = tabAt(e)
        if (index === null) pressed.current = null
        if (index === null || index < 0 || index === pressed.current) return
        pressed.current = index
        onTabChange?.(tabs[index].name, { replace: dragged.current })
        dragged.current = true
      }}
      onPointerUp={release}
      onPointerCancel={release}
      onPointerLeave={release}
    >
      {activeIndex >= 0 && (
        <Glass
          className="zkm-tab-bar__indicator"
          optics={INDICATOR_OPTICS}
          style={{
            // Glass only honors position from the style prop (it pins relative inline otherwise).
            position: "absolute",
            left: `${BAR_SIDE_PAD - LENS_OVERHANG}px`,
            width: `calc((100% - ${2 * BAR_SIDE_PAD}px - ${gap * (n - 1)}px) / ${n} + ${2 * LENS_OVERHANG}px)`,
            // translateX % is relative to the lens's own (overhung) width, so the
            // per-tab step trims the overhang back out: lensW + (gap - 2*overhang) = tabW + gap.
            transform: `translateX(calc(${activeIndex} * (100% + ${gap - 2 * LENS_OVERHANG}px)))`,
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
              // A keyboard click has no detail; only a pointer release can end a drag.
              if (e.detail > 0 && dragged.current) return
              onTabChange?.(t.name, { replace: false })
            }}
            aria-current={active ? "page" : undefined}
          >
            <span className="zkm-tab-bar__icon">
              <Icon name={t.icon} size={t.icon === "person" ? 21 : 20} />
            </span>
            <span className="zkm-tab-bar__label">{t.label}</span>
          </button>
        )
      })}
    </Glass>
  )
}

/** Positions a TabBar at the bottom of a screen with the dark halo glow behind it. */
export function TabBarShell({ tabs, activeTab, onTabChange, gap, className }: TabBarProps) {
  return (
    <div className={["zkm-tab-shell", className].filter(Boolean).join(" ")}>
      <div className="zkm-tab-shell__halo" />
      <TabBar tabs={tabs} activeTab={activeTab} onTabChange={onTabChange} gap={gap} />
    </div>
  )
}
