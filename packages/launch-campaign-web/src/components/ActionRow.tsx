import type { ReactNode } from "react"
import iconWalletLine from "../assets/icon-wallet-line.svg"
import iconUserSharedLine from "../assets/icon-user-shared-line.svg"

export type RowStatus =
  | { kind: "cta"; label: string; icon: ReactNode; highlight?: boolean; onClick: () => void }
  | { kind: "done"; label: string }

/** The frame's Remix line icons for the two option-row pills (Verify / Invite). */
export const walletLineIcon = <img src={iconWalletLine} alt="" width={14} height={14} />

export const userSharedLineIcon = <img src={iconUserSharedLine} alt="" width={14} height={14} />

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
