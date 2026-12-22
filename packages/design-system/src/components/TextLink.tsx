import type { ReactNode } from "react"
import { Icon, type IconName } from "./Icon"

export type TextLinkSize = 12 | 13 | 14 | 16

export interface TextLinkProps {
  children: ReactNode
  href?: string
  onClick?: () => void
  leadingIcon?: IconName
  trailingIcon?: IconName
  size?: TextLinkSize
  inline?: boolean
  gradient?: boolean
  disabled?: boolean
  ariaLabel?: string
  ariaDescribedBy?: string
  testId?: string
  className?: string
}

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
