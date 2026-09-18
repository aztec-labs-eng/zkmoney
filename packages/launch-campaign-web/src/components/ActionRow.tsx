import type { ReactNode } from "react"

export type RowStatus =
  | { kind: "cta"; label: string; icon: ReactNode; highlight?: boolean; onClick: () => void }
  | { kind: "done"; label: string }

export const walletIcon = (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
    <path d="M18 7h3a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h15v4ZM4 9v10h16V9H4Zm0-4v2h12V5H4Zm11 8h3v2h-3v-2Z" />
  </svg>
)

export const windowIcon = (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
    <path d="M3 3h18a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Zm1 6v10h16V9H4Zm0-4v2h16V5H4Z" />
  </svg>
)

export const personIcon = (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
    <path d="M12 2a5 5 0 1 1 0 10 5 5 0 0 1 0-10Zm0 2a3 3 0 1 0 0 6 3 3 0 0 0 0-6Zm0 9c4.42 0 8 1.79 8 4v3H4v-3c0-2.21 3.58-4 8-4Zm0 2c-3.87 0-6 1.5-6 2v1h12v-1c0-.5-2.13-2-6-2Z" />
  </svg>
)

export const depositIcon = (
  <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
    <path d="M18 7h3a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h15v4ZM4 9v10h16V9H4Zm0-4v2h12V5H4Zm11 8h3v2h-3v-2Z" />
  </svg>
)

export const shareBoxIcon = (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
    <path d="M10 3v2H5v14h14v-5h2v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h6Zm11 0v8h-2V6.4l-7.8 7.8-1.4-1.4L17.6 5H13V3h8Z" />
  </svg>
)

export function ActionRow({
  icon,
  title,
  subtext,
  status,
  extra,
}: {
  icon?: ReactNode
  title: string
  subtext: string
  status: RowStatus
  extra?: ReactNode
}) {
  return (
    <div className="lcw-row">
      {icon && <span className="lcw-row__icon">{icon}</span>}
      <span className="lcw-row__info">
        <span className="lcw-row__title">{title}</span>
        <span className="lcw-row__subtext">{subtext}</span>
      </span>
      {extra}
      {status.kind === "cta" ? (
        <button
          className={"lcw-row__cta" + (status.highlight ? " lcw-row__cta--highlight" : "")}
          onClick={status.onClick}
        >
          {status.label}
          {status.icon}
        </button>
      ) : (
        <span className="lcw-row__done">✓ {status.label}</span>
      )}
    </div>
  )
}
