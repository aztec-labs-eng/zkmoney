import { useId, type ReactNode } from "react"
import { GradientToggle, Icon, IconCircle, RowChevron, SettingsRow } from "@obsidion/web-ds"
import { useCopy } from "../../ui/hooks"

/** Captioned group of rows on one card — the `options_wrapper` frame. */
export function SettingsSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="ww-settings-section">
      <span className="ww-settings-section__title zkm-type-caption">{title}</span>
      <div className="ww-settings-section__card">{children}</div>
    </div>
  )
}

function TrailingValue({ children }: { children: string }) {
  return <span className="ww-settings-value">{children}</span>
}

/* The five row types below share one contract: the trailing affordance states the row's behavior
   (toggle = a setting, copy = copyable value, plain value = informational, chevron = opens
   in-app, external-link = leaves the app). Never mix them. */

export function ToggleRow(props: {
  icon: string
  label: string
  isOn: boolean
  onChange: (on: boolean) => void
  testId?: string
}) {
  return (
    <div data-testid={props.testId}>
      <SettingsRow
        icon={props.icon}
        label={props.label}
        trailing={<GradientToggle isOn={props.isOn} onChange={props.onChange} />}
      />
    </div>
  )
}

/** Copyable value: tapping anywhere copies `copyText` and confirms in place for 2s. */
export function CopyRow(props: {
  icon: string
  label: string
  value: string | undefined
  copyText?: string
  testId?: string
}) {
  const { copied, copy } = useCopy()
  const copyText = props.copyText ?? props.value
  return (
    <div data-testid={props.testId}>
      <SettingsRow
        icon={props.icon}
        label={props.label}
        onClick={copyText ? () => void copy(copyText) : undefined}
        trailing={
          copied ? (
            <span className="ww-settings-copied">
              <Icon name="check" size={14} color="var(--accent-green, #56E79D)" />
              Copied
            </span>
          ) : (
            <span className="ww-settings-copy">
              <TrailingValue>{props.value ?? "—"}</TrailingValue>
              <Icon name="copy" size={16} color="var(--text-secondary)" />
            </span>
          )
        }
      />
    </div>
  )
}

/** Informational value with no interaction. */
export function ValueRow(props: { icon: string; label: string; value: string; testId?: string }) {
  return (
    <div data-testid={props.testId}>
      <SettingsRow
        icon={props.icon}
        label={props.label}
        trailing={<TrailingValue>{props.value}</TrailingValue>}
      />
    </div>
  )
}

/** Opens something in-app. */
export function NavRow(props: {
  icon: string
  label: string
  onClick: () => void
  testId?: string
}) {
  return (
    <div data-testid={props.testId}>
      <SettingsRow
        icon={props.icon}
        label={props.label}
        onClick={props.onClick}
        trailing={<RowChevron />}
      />
    </div>
  )
}

/** Leaves the app — always a new tab. */
export function ExternalLinkRow(props: {
  icon: string
  label: string
  href: string
  testId?: string
}) {
  return (
    <a
      className="ww-settings-external"
      href={props.href}
      target="_blank"
      rel="noreferrer"
      data-testid={props.testId}
    >
      <SettingsRow
        icon={props.icon}
        label={props.label}
        trailing={<Icon name="share-box" size={16} color="var(--text-secondary)" />}
      />
    </a>
  )
}

/** Gradient promo card: leading icon, two-line text, trailing chevron. */
export function SettingsPromoCard(props: {
  icon: string
  title: string
  subtitle: string
  onClick: () => void
  testId?: string
}) {
  return (
    <button
      type="button"
      className="zkm-btn-reset zkm-pressable ww-settings-promo"
      onClick={props.onClick}
      data-testid={props.testId}
    >
      <IconCircle name={props.icon} />
      <span className="ww-settings-promo__text">
        <span className="ww-settings-promo__title">{props.title}</span>
        <span className="ww-settings-promo__subtitle">{props.subtitle}</span>
      </span>
      <span className="zkm-row-spacer" />
      <RowChevron />
    </button>
  )
}

/** Multi-line sibling of the design system's TextField, on the same field surface. */
export function TextAreaField(props: {
  label: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
  maxLength?: number
  rows?: number
}) {
  const id = useId()
  return (
    <div className="zkm-field">
      <label className="zkm-field__label" htmlFor={id}>
        {props.label}
      </label>
      <div className="zkm-field__box">
        <textarea
          id={id}
          className="zkm-field__input ww-settings-textarea"
          value={props.value}
          onChange={(e) => props.onChange(e.target.value)}
          placeholder={props.placeholder}
          maxLength={props.maxLength}
          rows={props.rows ?? 4}
        />
      </div>
    </div>
  )
}
