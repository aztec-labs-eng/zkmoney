import type { ReactNode } from "react"
import { Icon } from "@obsidion/web-ds"
import styles from "./MethodOption.module.css"

/** A banner's lift, glowing in the color of its kind of move. */
const GLOWS = {
  blue: "zkm-lift zkm-lift--blue",
  green: "zkm-lift zkm-lift--green",
  purple: "zkm-lift",
} as const

const chevron = (size: number) => (
  <span className={styles.chevron}>
    <Icon name="chevron-right" size={size} color="var(--text-secondary)" />
  </span>
)

/**
 * A card with a chevron that opens a way to move funds. Plain, it is a row with an icon, the
 * recommended one framed; as a `banner` it is the page's entry banner, glowing in the `banner` color
 * under the pointer or keyboard focus.
 */
export function MethodOption({
  icon,
  title,
  body,
  recommended = false,
  banner,
  onOpen,
  testId,
  children,
}: {
  icon?: ReactNode
  title: string
  body: string
  recommended?: boolean
  banner?: keyof typeof GLOWS
  onOpen: () => void
  testId?: string
  children?: ReactNode
}) {
  if (banner)
    return (
      <button
        type="button"
        className={`zkm-btn-reset zkm-pressable ${GLOWS[banner]} ${styles.banner}`}
        data-testid={testId}
        onClick={onOpen}
      >
        <span className={styles.text}>
          <b>{title}</b>
          <span>{body}</span>
        </span>
        <span className={styles.foot}>
          {children}
          {chevron(10)}
        </span>
      </button>
    )
  return (
    <button
      type="button"
      className={
        `zkm-btn-reset zkm-pressable ww-deposit__connect ${styles.row}` +
        (recommended ? " ww-paymethod--best" : "")
      }
      data-testid={testId}
      onClick={onOpen}
    >
      <span className={`ww-deposit__connect-icon ${styles.icon}`}>
        {icon}
      </span>
      <span className="ww-deposit__connect-text">
        <b>{title}</b>
        <span className={styles.body}>{body}</span>
        {children}
      </span>
      {chevron(16)}
    </button>
  )
}
