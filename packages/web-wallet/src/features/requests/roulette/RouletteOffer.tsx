import type { ReactNode } from "react"
import type { RequestInlinePacket } from "@obsidion/front-core"
import { Icon } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import { usdAtomic } from "../../../ui/format"
import { useSession } from "../../../session/session"
import { InvitationChrome } from "../../onboarding/InvitationChrome"
import { lockAtomic } from "./roulette"
import copy from "./roulette.copy"

/** A split request's landing: pay the share, or take a seat at its roulette table. */
export function RouletteOffer({
  packet,
  players,
  summary,
  onShare,
  onPlay,
}: {
  packet: RequestInlinePacket
  players: number
  summary: ReactNode
  onShare: () => void
  onPlay: () => void
}) {
  const { page } = useSession()
  const decimals = packet.tokenDecimals ?? 6
  return (
    <InvitationChrome page={page}>
      <div
        className="ww-invite__content ww-invite__content--landing ww-invite__content--pay"
        data-testid="roulette-offer"
      >
        {summary}
        <div className="ww-paymethods">
          <button
            type="button"
            className="zkm-btn-reset zkm-pressable ww-deposit__connect ww-paymethod"
            onClick={onShare}
          >
            <span className="ww-deposit__connect-icon">
              <Icon name="arrow-up" size={24} color="#fff" />
            </span>
            <span className="ww-deposit__connect-text">
              <b>{fmt(copy.share, { amount: usdAtomic(packet.amountAtomic, decimals) })}</b>
              <span>{fmt(copy.splitWays, { players })}</span>
            </span>
            <Icon name="chevron-right" size={16} color="var(--text-secondary)" />
          </button>
          <button
            type="button"
            className="zkm-btn-reset zkm-pressable ww-deposit__connect ww-paymethod ww-paymethod--best"
            data-testid="roulette-play"
            onClick={onPlay}
          >
            <span className="ww-deposit__connect-text">
              <b>{copy.play}</b>
              <span>
                {fmt(copy.playSub, {
                  lock: usdAtomic(lockAtomic(packet.amountAtomic, players), decimals),
                })}
              </span>
            </span>
            <Icon name="chevron-right" size={16} color="var(--text-secondary)" />
          </button>
        </div>
      </div>
    </InvitationChrome>
  )
}
