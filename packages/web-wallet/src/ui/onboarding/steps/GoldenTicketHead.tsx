import { useRef, useState } from "react"
import { createPortal } from "react-dom"
import {
  GoldenTicket,
  ticketAmountFigure,
  ticketTone as tone,
  type GoldenTicketProps,
  type TicketVariant,
} from "../../parts/GoldenTicket/GoldenTicket"
import { savePrefs } from "../../../platform/storage/deviceKeys"
import { useSession } from "../../../session/session"
import { senderLine } from "@obsidion/wallet-features/paylink/senderLine"
import { useStore } from "@obsidion/front-core/react"
import { openTicketIntroFlow } from "@obsidion/wallet-features/flows/onboarding/ticketIntroFlow"
import { useDomEffect, useDomLayoutEffect } from "../../parts/useDomEffect"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { fmt } from "@obsidion/wallet-features/fmt"
import copy from "@obsidion/wallet-features/onboarding/steps/GoldenTicketHead.copy"

/** `Claim @river and 25.00 DAI`; undefined until the amount is read. */
export function ticketClaimLabel(
  tag: string,
  amount: bigint | undefined,
  decimals: number,
  symbol: string,
): string | undefined {
  if (amount === undefined) return undefined
  return fmt(copy.claim, { tag, amount: ticketAmountFigure(amount, decimals), symbol })
}

/** What the link pays the new account. */
export function TicketPaymentCard({
  amount,
  tokenDecimals,
  tokenSymbol,
  senderTag,
  variant = "golden",
}: {
  amount: bigint
  tokenDecimals: number
  tokenSymbol: string
  senderTag?: string
  variant?: TicketVariant
}) {
  return (
    <div className={`ww-ticket-payment${tone(variant)}`}>
      <span className="ww-ticket-payment__label">{senderLine(senderTag)}</span>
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
  senderTag,
  variant = "golden",
}: {
  /** The link's amount; the payment card waits for it. */
  amount?: bigint
  tokenDecimals: number
  tokenSymbol: string
  /** The link creator's verified tag. */
  senderTag?: string
  /** Which ticket this is. `paid` has none: the payment pays the name's own price. */
  variant?: TicketVariant
}) {
  return (
    <div className={`ww-ticket-head${tone(variant)}`}>
      <span className="ww-ticket-head__badge">{copy[variant].badge}</span>
      <h2 className="ww-ticket-head__title">{copy[variant].title}</h2>
      {amount !== undefined && (
        <TicketPaymentCard
          amount={amount}
          tokenDecimals={tokenDecimals}
          tokenSymbol={tokenSymbol}
          senderTag={senderTag}
          variant={variant}
        />
      )}
    </div>
  )
}

/** The ticket itself, beside the form on a wide screen: what the link pays and the tag it names. */
export function GoldenTicketArt(props: GoldenTicketProps) {
  return (
    <div className={`ww-ticket-step__art${tone(props.variant ?? "golden")}`} aria-hidden>
      <GoldenTicket {...props} />
    </div>
  )
}

const matches = (query: string) => typeof matchMedia === "function" && matchMedia(query).matches

/**
 * A narrow screen has no room for the art, so the ticket opens the step once per browser and leaves
 * on its own or on a tap.
 */
/** Whether the intro opens over the form: on a phone, once per device. */
export const ticketIntroShows = (seen: boolean) => matches("(max-width: 959px)") && !seen

/** Covers the form until opened; `onGone` hands focus back to it. */
export function GoldenTicketIntro({
  onGone,
  ...props
}: Omit<GoldenTicketProps, "tag"> & { onGone: () => void }) {
  const { database, device, page } = useSession()
  const flow = useScreenFlow(
    {
      reducedMotion: () => matches("(prefers-reduced-motion: reduce)"),
      // Seen once it hands the form back: a reload while it covers the form shows it again.
      handBack: () => {
        savePrefs(database, { ticketIntroSeen: "true" })
        onGone()
      },
    },
    (latest) =>
      openTicketIntroFlow(
        { clock: page, shows: ticketIntroShows(device.get().ticketIntroSeen) },
        latest,
      ),
  )
  const state = useStore(flow.state)
  const button = useRef<HTMLButtonElement>(null)
  // Leaving hands the form back once the intro's animations finish or are cancelled; at once when
  // its stylesheet runs none.
  useDomLayoutEffect(() => {
    if (state !== "leaving") return
    let shown = true
    const running = button.current?.getAnimations?.() ?? []
    void Promise.allSettled(running.map((animation) => animation.finished)).then(() => {
      if (shown) flow.ended()
    })
    return () => {
      shown = false
    }
  }, [state, flow])
  // Past the art breakpoint the intro is hidden and nothing it waits for happens: hand back now.
  useDomEffect(() => {
    if (typeof matchMedia !== "function") return
    const wide = matchMedia("(min-width: 960px)")
    const widened = () => {
      if (wide.matches) flow.widened()
    }
    wide.addEventListener("change", widened)
    return () => wide.removeEventListener("change", widened)
  }, [flow])
  // Inside the sheet, a fixed intro takes the sheet's box until its slide-in ends, then jumps to the
  // screen's: it renders in the dialog itself, which never moves, so it covers the screen from its
  // first frame. Outside a dialog it stays where it is.
  const anchor = useRef<HTMLSpanElement>(null)
  const [host, setHost] = useState<HTMLElement | null>()
  useDomLayoutEffect(() => setHost(anchor.current?.closest("dialog") ?? null), [])
  if (state === "gone") return null
  const variant = props.variant ?? "golden"
  if (host === undefined) return <span ref={anchor} hidden />
  const intro = (
    <button
      ref={button}
      type="button"
      className={`zkm-btn-reset ww-ticket-intro${tone(variant)}`}
      data-leaving={state === "leaving" || undefined}
      aria-label={copy[variant].introLabel}
      // The dialog's first focus lands here while the form behind is inert.
      data-autofocus
      onClick={flow.open}
    >
      <GoldenTicket {...props} tag="" />
      <span className="ww-ticket-intro__hint">{copy[variant].introHint}</span>
    </button>
  )
  return host ? createPortal(intro, host) : intro
}
