import { Glass } from "@samasante/liquid-glass"
import { useRef, useState, type PointerEvent, type ReactNode, type TouchEvent } from "react"
import { Icon } from "./Icon"

export interface TabConfig {
  name: string
  label: string
  /** An `Icon` name, such as "house" or "arrow-up-right". */
  icon: string
  /** A small mark over the icon's corner, such as a "New" `ComingSoonPill`. */
  badge?: ReactNode
}

export interface TabBarProps {
  tabs: TabConfig[]
  activeTab: string
  /**
   * `replace` is set for each switch after the first in one drag, so a router replaces that entry
   * rather than pushing. Return false when the tab stays as it is, such as when a sheet opens
   * instead, so the bar does not buzz.
   */
  onTabChange?: (name: string, change: { replace: boolean }) => boolean | void
  /** Space between tabs, px. Without it, 16px from a 402px screen, less below so the labels keep air between them. */
  gap?: number
  /**
   * A flat bar across the full width, for docking to the bottom edge: no glass and no lens, the
   * active tab told by its ink alone.
   */
  docked?: boolean
  className?: string
}

/** Optics for the sliding active-tab lens: thin frost, gentle bend, strong RGB split. */
const INDICATOR_OPTICS = { frost: 2, strength: 0.08, dispersion: 0.5 }

/** Horizontal overhang of the lens past the active tab cell, per side. */
const LENS_OVERHANG = 3
/** Bar side padding budgets for the overhang; must match .zkm-tab-bar's side padding. */
const BAR_SIDE_PAD = 4 + LENS_OVERHANG

const reducedMotion = () => !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches

/** Android's tick. iOS Safari has no Vibration API. */
const vibrate = () => {
  if ("vibrate" in navigator) navigator.vibrate(10)
}

const isIOS = () =>
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)

/**
 * iOS Safari buzzes only when a touch toggles a native switch: a tap on it, or a drag that began on
 * it and, after a 200ms hold, carries its thumb past the middle. Script cannot trigger either, so
 * on iOS an invisible switch covers each tab. A press widens the pressed tab's switch to
 * SWITCH_SPAN bar widths with the finger a quarter of the way in. To buzz, the switch jumps half
 * its width, which puts the finger in its other half, and on the next touch move WebKit flips the
 * thumb under the finger.
 */
const SWITCH_SPAN = 6
const makeSwitch = (input: HTMLInputElement | null) => input?.setAttribute("switch", "")

/**
 * Bottom pill tab bar with a sliding liquid-glass indicator. 63px capsule
 * chrome; both the bar and the indicator are live glass (@samasante/liquid-glass):
 * Chrome/Edge bend the backdrop, Safari/Firefox get frost + tint + edge light.
 * Pressing and dragging along the bar switches to each tab the pointer enters.
 * Each change of tab buzzes.
 */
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
  /** Last tab the pressed primary pointer was on (-1 if it pressed between tabs); null when not pressed. */
  const pressed = useRef<number | null>(null)
  /** The last press switched tabs, so its release is not a tap. */
  const dragged = useRef(false)
  /** The last press was a touch, so a click on a switch is its own: onTouchEnd handled the tap. */
  const touched = useRef(false)
  /** The switch under the pressed finger (iOS), its tab, where the press put it, and its jump. */
  const held = useRef<{
    input: HTMLInputElement
    index: number | null
    left: number
    jump: number
    jumped: boolean
  } | null>(null)
  /** Bumped to replace the switches after a cancelled touch, so a pending hold timer finds none. */
  const [switches, setSwitches] = useState(0)
  const ios = isIOS()
  const release = (e: PointerEvent) => {
    if (e.isPrimary) pressed.current = null
  }
  /** Asks for a tab; true when the change should buzz. */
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
    // Lay out now, so WebKit's handling of this touch move already sees the switch moved.
    h.input.getBoundingClientRect()
  }
  /**
   * WebKit toggles the switch as its touch ends, and that toggle buzzes: let it through only for a
   * tap that changes the tab.
   */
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
    // A switch held 200ms keeps the page's mouse capture until WebKit handles its touch end, and
    // disabling it lets go.
    h.input.disabled = true
    setSwitches((n) => n + 1)
  }
  /** Tab level with a point (-1 in a gap); null off the bar or when something covers the bar. */
  const tabAt = (bar: HTMLElement, x: number, y: number) => {
    const box = bar.getBoundingClientRect()
    const middle = box.top + box.height / 2
    if (Math.abs(y - middle) > box.height) return null
    const hit = document.elementFromPoint(x, middle)
    if (!hit || !bar.contains(hit)) return null
    return [...bar.querySelectorAll(".zkm-tab-bar__tab")].findIndex((t) => t.contains(hit))
  }
  // Glass pins display:inline-block inline, so the flex layout must come through the style prop.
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
        // Off hit testing, so another finger lands on the tab rather than this switch.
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
            // Glass only honors position from the style prop (it pins relative inline otherwise).
            position: "absolute",
            left: `${BAR_SIDE_PAD - LENS_OVERHANG}px`,
            width: `calc((100% - ${2 * BAR_SIDE_PAD}px - ${n - 1} * ${space}) / ${n} + ${
              2 * LENS_OVERHANG
            }px)`,
            // translateX % is relative to the lens's own (overhung) width, so the
            // per-tab step trims the overhang back out: lensW + (gap - 2*overhang) = tabW + gap.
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
              // A keyboard click has no detail; only a pointer release can end a drag.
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

/** Positions a TabBar at the bottom of a screen with the dark halo glow behind it. */
export function TabBarShell({ tabs, activeTab, onTabChange, gap, className }: TabBarProps) {
  return (
    <div className={["zkm-tab-shell", className].filter(Boolean).join(" ")}>
      <div className="zkm-tab-shell__halo" />
      <TabBar tabs={tabs} activeTab={activeTab} onTabChange={onTabChange} gap={gap} />
    </div>
  )
}
