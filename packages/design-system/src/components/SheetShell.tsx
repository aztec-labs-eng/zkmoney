import type { ReactNode, Ref } from "react"
import { PrimaryGradientButton } from "./Buttons"
import { Icon } from "./Icon"

export interface SheetAction {
  label: string
  onClick: () => void
  disabled?: boolean
  loading?: boolean
  testId?: string
}

export type SheetHero = "key" | "ready" | "protected" | "warning" | "error" | "success" | "added"

const HERO_BADGE = { key: "key-fill", ready: "check" } as const

export interface SheetShellProps {
  hero?: SheetHero
  title: string
  lead?: ReactNode
  children?: ReactNode
  primary?: SheetAction & { style?: "gradient" | "plain" }
  secondary?: SheetAction
  note?: string
  titleInset?: boolean
  footnote?: string
  ref?: Ref<HTMLDivElement>
}

function SheetHeroMark({ hero }: { hero: SheetHero }) {
  switch (hero) {
    case "key":
    case "ready":
      return (
        <span className="zkm-sheet-shell__key" aria-hidden>
          <Icon name={HERO_BADGE[hero]} size={32} color="#fff" />
        </span>
      )
    case "protected":
      return (
        <span className="zkm-sheet-shell__key zkm-sheet-shell__key--protected" aria-hidden>
          <Icon name="shield-check" size={28} color="#fff" />
        </span>
      )
    case "warning":
      return <Icon name="alert-fill" size={40} color="var(--accent-warning)" />
    case "error":
      return <Icon name="x" size={48} color="var(--accent-pink)" />
    case "success":
      return <Icon name="check-micro" size={48} color="var(--accent-green)" />
    case "added":
      return (
        <span className="zkm-sheet-shell__key" aria-hidden>
          <Icon name="check" size={28} color="#fff" />
        </span>
      )
  }
}

export function SheetShell({
  hero,
  title,
  lead,
  children,
  primary,
  secondary,
  note,
  titleInset = false,
  footnote,
  ref,
}: SheetShellProps) {
  return (
    <div
      className={titleInset ? "zkm-sheet-shell zkm-sheet-shell--title-inset" : "zkm-sheet-shell"}
      ref={ref}
    >
      <div className="zkm-sheet-shell__head">
        {hero && <SheetHeroMark hero={hero} />}
        <div className="zkm-sheet-shell__titles">
          <h2 className="zkm-gradient-text zkm-gradient-text--title zkm-sheet-shell__title">
            {title}
          </h2>
          {lead && <div className="zkm-sheet-shell__lead">{lead}</div>}
        </div>
      </div>
      {children && <div className="zkm-sheet-shell__body">{children}</div>}
      {(primary || secondary) && (
        <SheetActions>
          {note && <p className="zkm-sheet-shell__note">{note}</p>}
          {primary && (
            <PrimaryGradientButton
              title={primary.label}
              buttonStyle={primary.style}
              isDisabled={primary.disabled}
              isLoading={primary.loading}
              onClick={primary.onClick}
              testId={primary.testId}
            />
          )}
          {footnote && <p className="zkm-sheet-shell__footnote">{footnote}</p>}
          {secondary && (
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable zkm-sheet-shell__secondary"
              disabled={secondary.disabled || secondary.loading}
              onClick={secondary.onClick}
              data-testid={secondary.testId}
            >
              {secondary.label}
            </button>
          )}
        </SheetActions>
      )}
    </div>
  )
}

export interface SheetActionsProps {
  children: ReactNode
  className?: string
}

export function SheetActions({ children, className }: SheetActionsProps) {
  return (
    <div
      className={className ? `zkm-sheet-shell__actions ${className}` : "zkm-sheet-shell__actions"}
    >
      {children}
    </div>
  )
}

export interface SheetCardProps {
  label?: string
  children: ReactNode
}

export function SheetCard({ label, children }: SheetCardProps) {
  const box = <div className="zkm-sheet-card">{children}</div>
  if (!label) return box
  return (
    <section className="zkm-sheet-card-group">
      <h3 className="zkm-sheet-card-group__label">{label}</h3>
      {box}
    </section>
  )
}
