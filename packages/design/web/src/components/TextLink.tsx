import type { ReactNode } from "react"
import { Icon, type IconName } from "./Icon"

/** The design system's font sizes a text link may take, from --font-size-12 to --font-size-16. */
export type TextLinkSize = 12 | 13 | 14 | 16

export interface TextLinkProps {
  children: ReactNode
  /** Opens in a new tab. Without it the link is a button. */
  href?: string
  onClick?: () => void
  /** Before the label, as a back link's chevron. */
  leadingIcon?: IconName
  /** After the label, as Scan QR code's scan mark. */
  trailingIcon?: IconName
  /** One of the standard font sizes; 14 by default. */
  size?: TextLinkSize
  /** Inside a sentence: the sentence's own size and line height, and no padding. */
  inline?: boolean
  /** In the link gradient, as Split this amount with friends: `zkm-gradient-link`. */
  gradient?: boolean
  disabled?: boolean
  ariaLabel?: string
  ariaDescribedBy?: string
  testId?: string
  className?: string
}

/** A text link, as "View all contacts": medium weight in the primary text color, its icons beside it. */
export function TextLink({
  children,
  href,
  onClick,
  leadingIcon,
  trailingIcon,
  size = 14,
  inline,
  gradient,
  disabled,
  ariaLabel,
  ariaDescribedBy,
  testId,
  className,
}: TextLinkProps) {
  const classes = [
    "zkm-btn-reset zkm-text-link",
    inline ? "zkm-text-link--inline" : "zkm-text-link--" + size,
    gradient && "zkm-gradient-link",
    className,
  ]
    .filter(Boolean)
    .join(" ")
  const iconSize = inline ? 14 : size
  const body = (
    <>
      {leadingIcon && <Icon name={leadingIcon} size={iconSize} />}
      {children}
      {trailingIcon && <Icon name={trailingIcon} size={iconSize} />}
    </>
  )
  if (href)
    return (
      <a
        className={classes}
        href={href}
        target="_blank"
        rel="noreferrer"
        onClick={onClick}
        aria-label={ariaLabel}
        aria-describedby={ariaDescribedBy}
        data-testid={testId}
      >
        {body}
      </a>
    )
  return (
    <button
      type="button"
      className={classes}
      onClick={onClick}
      disabled={disabled}
      aria-label={ariaLabel}
      aria-describedby={ariaDescribedBy}
      data-testid={testId}
    >
      {body}
    </button>
  )
}
