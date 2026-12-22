import type { CSSProperties, ReactNode } from "react"
import { GradientInitialAvatar } from "./Avatars"
import { Spinner } from "./Effects"

const DEFAULT_AVATAR_COLORS: readonly [string, string] = ["#A000FF", "#0099FF"]

function formatBalance(balance: number): string {
  return Number.isInteger(balance) ? `$${balance}` : `$${balance.toFixed(2)}`
}

export interface AmountSourceCardProps {
  senderName: string
  senderHandle: string
  senderAvatarColors?: readonly [string, string]
  balance: number
  amount: ReactNode
  className?: string
  style?: CSSProperties
}

export function AmountSourceCard({
  senderName,
  senderHandle,
  senderAvatarColors,
  balance,
  amount,
  className,
  style,
}: AmountSourceCardProps) {
  return (
    <div
      className={["zkm-amount-source", className].filter(Boolean).join(" ")}
      style={{ borderRadius: 12, ...style }}
    >
      <div className="zkm-amount-source__header">
        <span className="zkm-amount-source__label">From:</span>
        <span className="zkm-amount-source__balance">
          <span>Balance:</span>
          <span>{formatBalance(balance)}</span>
        </span>
      </div>
      <div className="zkm-amount-source__row">
        <GradientInitialAvatar name={senderName} colors={senderAvatarColors ?? DEFAULT_AVATAR_COLORS} size={40} />
        <span className="zkm-amount-source__id">
          <span className="zkm-amount-source__name">{senderName}</span>
          <span className="zkm-amount-source__handle">{senderHandle}</span>
        </span>
        <span className="zkm-row-spacer" />
        <span className="zkm-amount-source__amount">{amount}</span>
      </div>
    </div>
  )
}

export interface TransferAmountPerson {
  name: string
  handle: string
  colors?: readonly [string, string]
}

const CORNERS: Record<NonNullable<TransferAmountCardProps["cornerStyle"]>, string> = {
  all: "12px",
  top: "12px 12px 4px 4px",
  bottom: "4px 4px 12px 12px",
}

export interface TransferAmountCardProps {
  roleLabel: string
  person: TransferAmountPerson
  balanceText?: string
  balanceLoading?: boolean
  amountColor?: string
  amountCaption?: string
  cornerStyle?: "top" | "bottom" | "all"
  amount: ReactNode
  className?: string
  style?: CSSProperties
}

export function TransferAmountCard({
  roleLabel,
  person,
  balanceText,
  balanceLoading = false,
  amountColor,
  amountCaption,
  cornerStyle = "all",
  amount,
  className,
  style,
}: TransferAmountCardProps) {
  return (
    <div
      className={["zkm-amount-source", className].filter(Boolean).join(" ")}
      style={{ borderRadius: CORNERS[cornerStyle], ...style }}
    >
      <div className="zkm-amount-source__header">
        <span className="zkm-amount-source__label">{roleLabel}</span>
        <span className="zkm-amount-source__balance">
          <span>Balance:</span>
          {balanceLoading ? <Spinner size={10} /> : <span>{balanceText ?? "$0"}</span>}
        </span>
      </div>
      <div className="zkm-amount-source__row">
        <GradientInitialAvatar name={person.name} colors={person.colors ?? DEFAULT_AVATAR_COLORS} size={40} />
        <span className="zkm-amount-source__id">
          <span className="zkm-amount-source__name">{person.name}</span>
          <span className="zkm-amount-source__handle">{person.handle}</span>
        </span>
        <span className="zkm-row-spacer" />
        <span className="zkm-amount-source__trailing">
          <span className="zkm-amount-source__amount" style={amountColor ? { color: amountColor } : undefined}>
            {amount}
          </span>
          {amountCaption && <span className="zkm-amount-source__caption">{amountCaption}</span>}
        </span>
      </div>
    </div>
  )
}
