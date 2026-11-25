import type { ReactNode, Ref } from "react"
import { PrimaryGradientButton } from "./Buttons"
import { Icon } from "./Icon"

export interface SheetAction {
  label: string
  onClick: () => void
  disabled?: boolean
  loading?: boolean
  /** Stable hook for the e2e, so a copy change is not a red suite. */
  testId?: string
}

/**
 * key = a step of a flow; ready = a step done, the flow going on; protected = an account's
 * passkeys in place; warning = a wait or a fix; error = a failure; success = done;
 * added = something saved, as a new contact.
 */
export type SheetHero = "key" | "ready" | "protected" | "warning" | "error" | "success" | "added"

const HERO_BADGE = { key: "key-fill", ready: "check" } as const

export interface SheetShellProps {
  /** Small caps line above the hero, e.g. "Step 2 of 4". */
  eyebrow?: string
  /** Omit for a step that opens on its title alone. */
  hero?: SheetHero
  title: string
  lead?: ReactNode
  /** Boxes under the lead, stacked 12px apart. */
  children?: ReactNode
  /** "plain" is the gray capsule for a sheet whose only way on is to close it. */
  primary?: SheetAction & { style?: "gradient" | "plain" }
  /** Text button under the primary. */
  secondary?: SheetAction
  /** A line above the primary that stays in view with it, e.g. which passkey to pick. */
  note?: string
  /** A quiet line under the primary, e.g. that a payment is final. */
  footnote?: string
  /** Keeps the title clear of the host's back and close buttons on its row. */
  titleInset?: boolean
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
      return <Icon name="x-mark" size={48} color="var(--accent-pink)" />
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

/**
 * Body of a guided-flow sheet: hero mark, title, lead, boxes, actions. Transparent: the host dialog
 * draws the card and the close button, and on phones docks it as the bottom sheet.
 */
export function SheetShell({
  eyebrow,
  hero,
  title,
  lead,
  children,
  primary,
  secondary,
  note,
  footnote,
  titleInset = false,
  ref,
}: SheetShellProps) {
  return (
    <div
      className={titleInset ? "zkm-sheet-shell zkm-sheet-shell--title-inset" : "zkm-sheet-shell"}
      ref={ref}
    >
      <div className="zkm-sheet-shell__head">
        {eyebrow && <p className="zkm-sheet-shell__eyebrow">{eyebrow}</p>}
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

/**
 * A sheet's actions, pinned to the bottom of its scrolling card while the content scrolls under
 * them. The host sets `--sheet-actions-inset` to its bottom padding.
 */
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
  /** Caption above the box, e.g. "On this account". */
  label?: string
  children: ReactNode
}

/** Bordered box that groups rows on a sheet. */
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
