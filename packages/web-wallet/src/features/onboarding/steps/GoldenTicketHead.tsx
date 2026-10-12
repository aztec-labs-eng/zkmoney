import type { ComponentProps } from "react"
import { floorToCents } from "../../../ui/format"

/** `25.00`: a ticket amount floored to cents, so it never shows more than the link pays. */
export function ticketAmountFigure(amount: bigint, decimals: number): string {
  return Number(floorToCents(amount, decimals)).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
}

/** `Claim @river and 25.00 DAI`; undefined until the amount is read. */
export function ticketClaimLabel(
  tag: string,
  amount: bigint | undefined,
  decimals: number,
  symbol: string,
): string | undefined {
  if (amount === undefined) return undefined
  return `Claim @${tag} and ${ticketAmountFigure(amount, decimals)} ${symbol}`
}

/** What the link pays the new account. */
export function TicketPaymentCard({
  amount,
  tokenDecimals,
  tokenSymbol,
}: {
  amount: bigint
  tokenDecimals: number
  tokenSymbol: string
}) {
  return (
    <div className="ww-ticket-payment">
      <span className="ww-ticket-payment__label">@sender sent you</span>
      <span className="ww-ticket-payment__amount" data-testid="paylink-signup-paylink">
        {ticketAmountFigure(amount, tokenDecimals)}{" "}
        <span className="ww-ticket-payment__symbol">{tokenSymbol}</span>
      </span>
    </div>
  )
}

/** The top of the golden ticket signup (mockup frame 6). */
export function GoldenTicketHead({
  amount,
  tokenDecimals,
  tokenSymbol,
}: {
  /** The link's amount; the payment card waits for it. */
  amount?: bigint
  tokenDecimals: number
  tokenSymbol: string
}) {
  return (
    <div className="ww-ticket-head">
      <span className="ww-ticket-head__badge">Golden ticket</span>
      <h2 className="ww-ticket-head__title">Pick any name, free</h2>
      {amount !== undefined && (
        <TicketPaymentCard
          amount={amount}
          tokenDecimals={tokenDecimals}
          tokenSymbol={tokenSymbol}
        />
      )}
    </div>
  )
}

/** The ticket itself, beside the form on a wide screen: what the link pays and the tag it names. */
export function GoldenTicketArt({
  amount,
  tokenDecimals,
  tokenSymbol,
  tag,
}: ComponentProps<typeof GoldenTicketHead> & { tag: string }) {
  return (
    <div className="ww-ticket-step__art" data-testid="ticket-art" aria-hidden>
      <div className="ww-golden-ticket">
        <div className="ww-golden-ticket__top">
          <span className="ww-golden-ticket__kicker">Golden ticket</span>
          <span className="ww-golden-ticket__admit">Admit one</span>
        </div>
        <div className="ww-golden-ticket__body">
          <span className="ww-golden-ticket__label">@sender sent you</span>
          <span className="ww-golden-ticket__amount">
            {amount === undefined ? "…" : ticketAmountFigure(amount, tokenDecimals)}
            <small>{tokenSymbol}</small>
          </span>
        </div>
        <div className="ww-golden-ticket__stub">
          <span className="ww-golden-ticket__label">Your name</span>
          <span className={`ww-golden-ticket__tag${tag ? "" : " ww-golden-ticket__tag--empty"}`}>
            @{tag || "yourname"}
            <small>.zk.money</small>
          </span>
          <span className="ww-golden-ticket__stamp">Free</span>
        </div>
      </div>
    </div>
  )
}
