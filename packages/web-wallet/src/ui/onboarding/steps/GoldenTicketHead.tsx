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

export function ticketClaimLabel(
  tag: string,
  amount: bigint | undefined,
  decimals: number,
  symbol: string,
): string | undefined {
  if (amount === undefined) return undefined
  return fmt(copy.claim, { tag, amount: ticketAmountFigure(amount, decimals), symbol })
}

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

export function GoldenTicketHead({
  amount,
  tokenDecimals,
  tokenSymbol,
  senderTag,
  variant = "golden",
}: {
  amount?: bigint
  tokenDecimals: number
  tokenSymbol: string
  senderTag?: string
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

export function GoldenTicketArt(props: GoldenTicketProps) {
  return (
    <div className={`ww-ticket-step__art${tone(props.variant ?? "golden")}`} aria-hidden>
      <GoldenTicket {...props} />
    </div>
  )
}

const matches = (query: string) => typeof matchMedia === "function" && matchMedia(query).matches

export const ticketIntroShows = (seen: boolean) => matches("(max-width: 959px)") && !seen

export function GoldenTicketIntro({
  onGone,
  ...props
}: Omit<GoldenTicketProps, "tag"> & { onGone: () => void }) {
  const { database, device, page } = useSession()
  const flow = useScreenFlow(
    {
      reducedMotion: () => matches("(prefers-reduced-motion: reduce)"),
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
  useDomEffect(() => {
    if (typeof matchMedia !== "function") return
    const wide = matchMedia("(min-width: 960px)")
    const widened = () => {
      if (wide.matches) flow.widened()
    }
    wide.addEventListener("change", widened)
    return () => wide.removeEventListener("change", widened)
  }, [flow])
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
      data-autofocus
      onClick={flow.open}
    >
      <GoldenTicket {...props} tag="" />
      <span className="ww-ticket-intro__hint">{copy[variant].introHint}</span>
    </button>
  )
  return host ? createPortal(intro, host) : intro
}
