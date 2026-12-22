import { senderLine } from "@obsidion/wallet-features/paylink/senderLine"
import { floorToCents } from "../format"
import copy from "./GoldenTicket.copy"
import styles from "./GoldenTicket.module.css"

export type TicketVariant = "golden" | "paid" | "welcomeBack"

export const ticketTone = (variant: TicketVariant) =>
  variant === "welcomeBack" ? " ww-ticket--brand" : ""

export function ticketAmountFigure(amount: bigint, decimals: number): string {
  return Number(floorToCents(amount, decimals)).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
}

export interface GoldenTicketProps {
  amount?: bigint
  tokenDecimals: number
  tokenSymbol: string
  senderTag?: string
  tag: string
  variant?: TicketVariant
  unpaid?: boolean
  free?: boolean
}

export function GoldenTicket({
  amount,
  tokenDecimals,
  tokenSymbol,
  senderTag,
  tag,
  variant = "golden",
  unpaid = false,
  free = variant !== "paid",
}: GoldenTicketProps) {
  return (
    <div className={`ww-golden-ticket${ticketTone(variant)}`}>
      <div className={styles.top}>
        <span>{copy.kicker[variant]}</span>
        <span className={styles.admit}>{copy.admit}</span>
      </div>
      <div className={styles.body}>
        {!unpaid && (
          <>
            <span className={styles.label}>{senderLine(senderTag)}</span>
            <span className={styles.amount}>
              {amount === undefined ? "--" : ticketAmountFigure(amount, tokenDecimals)}
              <small>{tokenSymbol}</small>
            </span>
          </>
        )}
      </div>
      <div className={styles.stub}>
        <span className={styles.label}>{copy.yourName}</span>
        <span className={tag ? styles.tag : `${styles.tag} ${styles.tagEmpty}`}>
          @{tag || copy.tagPlaceholder}
          <small>{copy.domain}</small>
        </span>
        {free && <span className={styles.stamp}>{copy.free}</span>}
      </div>
    </div>
  )
}
