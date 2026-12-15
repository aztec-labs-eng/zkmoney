import { senderLine } from "@obsidion/wallet-features/paylink/senderLine"
import { floorToCents } from "../format"
import copy from "./GoldenTicket.copy"
import styles from "./GoldenTicket.module.css"

/**
 * Which ticket a signup draws: a golden ticket, a payment link that pays for the name, or a past
 * user's welcome-back ticket in the brand colors.
 */
export type TicketVariant = "golden" | "paid" | "welcomeBack"

/** The brand tone's class for a ticket part, or none for gold. */
export const ticketTone = (variant: TicketVariant) =>
  variant === "welcomeBack" ? " ww-ticket--brand" : ""

/** `25.00`: a ticket amount floored to cents, so it never shows more than the link pays. */
export function ticketAmountFigure(amount: bigint, decimals: number): string {
  return Number(floorToCents(amount, decimals)).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
}

export interface GoldenTicketProps {
  /** The link's amount; the ticket shows a placeholder until it is read. */
  amount?: bigint
  tokenDecimals: number
  tokenSymbol: string
  /** The link creator's verified tag. */
  senderTag?: string
  /** The tag the ticket names; the placeholder while empty. */
  tag: string
  /** Which ticket this is. `paid` has no Free stamp: the payment pays the name's own price. */
  variant?: TicketVariant
  /** No link pays this ticket, so it names only the tag. */
  unpaid?: boolean
  /** Whether the ticket stamps its name Free: every ticket but a `paid` one, unless set. */
  free?: boolean
}

/** The ticket: what the link pays, who sent it, and the tag it names. */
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
