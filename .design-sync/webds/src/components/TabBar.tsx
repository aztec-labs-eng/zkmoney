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
  onTabChange?: (name: string) => void
  className?: string
}

/**
 * Bottom pill tab bar with a sliding liquid-glass indicator. 63px capsule
 * chrome; the indicator animates to the active tab.
 */
export function TabBar({ tabs, activeTab, onTabChange, className }: TabBarProps) {
  const n = tabs.length
  const activeIndex = Math.max(
    0,
    tabs.findIndex((t) => t.name === activeTab),
  )
  return (
    <div className={["zkm-tab-bar", className].filter(Boolean).join(" ")}>
      <span
        className="zkm-tab-bar__indicator"
        style={{
          width: `calc((100% - 8px - ${16 * (n - 1)}px) / ${n})`,
          transform: `translateX(calc(${activeIndex} * (100% + 16px)))`,
        }}
      />
      {tabs.map((t) => {
        const active = t.name === activeTab
        return (
          <button
            key={t.name}
            type="button"
            className={`zkm-btn-reset zkm-tab-bar__tab${active ? " zkm-tab-bar__tab--active" : ""}`}
            onClick={() => onTabChange?.(t.name)}
            aria-current={active || undefined}
          >
            <span className="zkm-tab-bar__icon">
              <Icon name={t.icon} size={t.icon === "person" ? 21 : 20} />
            </span>
            <span className="zkm-tab-bar__label">{t.label}</span>
          </button>
        )
      })}
    </div>
  )
}

/** Positions a TabBar at the bottom of a screen with the dark halo glow behind it. */
export function TabBarShell({ tabs, activeTab, onTabChange, className }: TabBarProps) {
  return (
    <div className={["zkm-tab-shell", className].filter(Boolean).join(" ")}>
      <div className="zkm-tab-shell__halo" />
      <TabBar tabs={tabs} activeTab={activeTab} onTabChange={onTabChange} />
    </div>
  )
}
