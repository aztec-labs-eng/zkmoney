/**
 * The Earn page's hero over `EarnSummary`: the headline value, the growth figure, the amounts
 * still on the rail, the Home figure verbatim, the moves that need a look and the two actions.
 * Every figure arrives through the summary and the card sums nothing: in-flight amounts are their
 * own lines, never folded into a headline, and Home is `useBalance().walletBalance` untouched.
 * What renders, disables or hides follows `capabilities`, never the adapter's identity.
 */
import {
  ComingSoonPill,
  GradientToggle,
  Icon,
  PrimaryGradientButton,
  StatusBadge,
} from "@obsidion/web-ds"
import type {
  EarnCapabilities,
  EarnHealth,
  EarnMoveView,
  EarnPreferences,
  EarnSummary,
} from "@obsidion/front-core"
import { usdBalance } from "../../ui/format"
import { BalanceSkeleton, TextSkeleton } from "../../ui/Skeletons"
import { splitTicking, usdAtomic, usdCompactAtomic } from "./earnFormat"

export interface EarnBalanceCardProps {
  summary: EarnSummary
  capabilities: EarnCapabilities
  /** The rail's health, for the paused and frozen notices; the actions read `summary` alone. */
  health: EarnHealth
  /** Moves read from storage and the position read once; the headline shimmers until then. */
  hydrated: boolean
  /** `useBalance().walletBalance`, shown verbatim. Nothing is subtracted from it here. */
  walletBalance: string
  balanceKnown: boolean
  preferences: EarnPreferences
  onPreference: (patch: Partial<EarnPreferences>) => void
  onAdd: () => void
  onWithdraw: () => void
  /** "Check again" on the delayed notice: a re-poll of that move. */
  onCheckAgain: (moveId: string) => void
}

const RATE_TITLE = "Sky Savings Rate today. It can change."
const ESTIMATE_TITLE = "Estimated at today's rate, refreshes with the network"
const GROWTH_TITLE = "What your Earn balance is worth above what you added, at today's share price."
const MOCK_TITLE = "Moves are simulated. Your Home balance doesn't change."
/** The neutral capsule the history rows use for "Check again". */
const TEXT_BUTTON = "zkm-btn-reset zkm-pressable zkm-activity-action zkm-activity-action--neutral"

/** One line on the attention strip; `checkAgain` names the delayed moves its button re-polls. */
interface Notice {
  text: string
  checkAgain?: string[]
}

/**
 * What needs a look, one line per condition rather than per move: the delayed moves share a
 * "Check again", a failed stake and a failed exit each say where the amount still is, and the
 * rail's own state comes last. Empty when nothing does.
 */
function notices(attention: EarnMoveView[], health: EarnHealth): Notice[] {
  const out: Notice[] = []
  const delayed = attention.filter((view) => view.delayed).map((view) => view.move.id)
  if (delayed.length > 0) {
    out.push({ text: "A move is taking longer than usual.", checkAgain: delayed })
  }
  if (attention.some((view) => view.move.phase === "recoverable")) {
    out.push({ text: "A move needs recovery." })
  }
  const failed = attention.filter((view) => view.move.phase === "failed")
  if (failed.some((view) => view.move.kind === "stake")) {
    out.push({ text: "A move failed. The amount is still in your Home balance." })
  }
  if (failed.some((view) => view.move.kind !== "stake")) {
    out.push({ text: "A move failed. The amount is still in your Earn balance." })
  }
  if (health.sky === "paused") {
    out.push({ text: "Sky is paused. Withdrawals complete when it resumes." })
  }
  if (health.withdrawalPortal === "frozen") {
    out.push({ text: "Withdrawals are paused on this network." })
  }
  if (health.depositPortal === "frozen") {
    out.push({ text: "Adding funds is paused on this network." })
  }
  return out
}

/** `+$0.02` for growth, `$0.00` at par, `-$1.50` when the share price fell below the cost basis. */
function growthFigure(growthAtomic: bigint): string {
  return growthAtomic > 0n ? `+${usdAtomic(growthAtomic)}` : usdAtomic(growthAtomic)
}

export function EarnBalanceCard({
  summary,
  capabilities,
  health,
  hydrated,
  walletBalance,
  balanceKnown,
  preferences,
  onPreference,
  onAdd,
  onWithdraw,
  onCheckAgain,
}: EarnBalanceCardProps) {
  // The micro digits are a projection between reads: shown only where the adapter says the
  // projection means something, and only over a position that has something to project.
  const ticking = capabilities.liveEstimate && summary.funded
  const { whole, ticking: micro } = splitTicking(summary.estimatedValueAtomic)
  const strip = notices(summary.attention, health)
  const inTransit = summary.inTransitToEarnAtomic > 0n || summary.inTransitToHomeAtomic > 0n
  // Nothing added has nothing to grow, so an empty position reads an exact $0.00; the figure is
  // unknown only over shares whose cost basis the adapter cannot book.
  const growth = summary.growthAtomic ?? (summary.funded ? null : 0n)
  // A saved top-up shows whatever the rail can run, so Stop is always reachable; only the sheet
  // that sets one is gated on `capabilities.recurring`.
  const topUp = preferences.monthlyTopUpAtomic
  return (
    <section className="ww-earn-card ww-earn-hero" aria-label="Earn balance">
      <div className="ww-earn-hero__head">
        <span>Earn balance</span>
        <span
          className="ww-earn-apy"
          data-muted={summary.apyLabel === null || undefined}
          title={RATE_TITLE}
        >
          {summary.apyLabel ?? "Rate unavailable"}
        </span>
        {!capabilities.movesFunds && (
          <span className="ww-earn-apy ww-earn-pill--mock" title={MOCK_TITLE}>
            Mock rail
          </span>
        )}
      </div>
      <div className="ww-earn-hero__stats">
        {hydrated ? (
          <span
            className="ww-earn-hero__amount"
            data-funded={summary.funded || undefined}
            data-testid="earn-balance"
          >
            {ticking ? whole : usdAtomic(summary.estimatedValueAtomic)}
            {ticking && (
              <small aria-hidden title={ESTIMATE_TITLE}>
                {micro}
              </small>
            )}
          </span>
        ) : (
          <BalanceSkeleton />
        )}
        <span className="ww-earn-hero__rewards">
          <span>
            Growth
            <i role="img" aria-label="About growth" title={GROWTH_TITLE}>
              <Icon name="info-circle" size={12} />
            </i>
          </span>
          {!hydrated ? (
            <TextSkeleton width={80} />
          ) : growth === null ? (
            <span>not available on this device</span>
          ) : (
            <b data-positive={growth > 0n || undefined}>{growthFigure(growth)}</b>
          )}
        </span>
      </div>
      {inTransit && (
        <div className="ww-earn-hero__transit">
          {summary.inTransitToEarnAtomic > 0n && (
            <span>
              On the way to Earn · {usdAtomic(summary.inTransitToEarnAtomic)}
              <StatusBadge label="Moving" badgeStyle="pending" />
            </span>
          )}
          {summary.inTransitToHomeAtomic > 0n && (
            <span>
              Leaving Earn · {usdAtomic(summary.inTransitToHomeAtomic)}
              <StatusBadge label="Moving" badgeStyle="pending" />
            </span>
          )}
        </div>
      )}
      {strip.length > 0 && (
        <div className="ww-earn-hero__status" role="status">
          {strip.map((notice) => {
            const ids = notice.checkAgain
            return (
              <span key={notice.text}>
                {notice.text}
                {ids && (
                  <button
                    type="button"
                    className={TEXT_BUTTON}
                    onClick={() => ids.forEach((id) => onCheckAgain(id))}
                  >
                    Check again
                  </button>
                )}
              </span>
            )
          })}
        </div>
      )}
      <div className="ww-earn-hero__actions">
        <div className="ww-earn-home-row">
          <span>
            Home balance · <b>{balanceKnown ? usdBalance(walletBalance) : "—"}</b>
            {!capabilities.movesFunds && " · doesn't change on the mock rail"}
          </span>
          <label>
            Include cents
            {capabilities.centsSweep ? (
              <GradientToggle
                isOn={preferences.includeCents}
                onChange={(on) => onPreference({ includeCents: on })}
              />
            ) : (
              <>
                <ComingSoonPill />
                {/* The DS toggle has no disabled state; the same markup, natively disabled. */}
                <button
                  type="button"
                  role="switch"
                  aria-checked={false}
                  disabled
                  className="zkm-btn-reset zkm-toggle"
                  title="Coming soon"
                >
                  <span className="zkm-toggle__knob" />
                </button>
              </>
            )}
          </label>
        </div>
        <div className="ww-earn-hero__buttons">
          <PrimaryGradientButton
            title="Add funds"
            testId="earn-add-funds"
            isDisabled={!summary.canStake}
            onClick={onAdd}
          />
          <button
            type="button"
            className="zkm-btn-reset ww-earn-btn-secondary"
            disabled={!summary.canExit}
            data-testid="earn-withdraw"
            onClick={onWithdraw}
          >
            Withdraw
          </button>
        </div>
      </div>
      {topUp !== null && topUp > 0n && (
        <div className="ww-earn-hero__topup">
          Adds {usdCompactAtomic(topUp)} every month on the 1st ·{" "}
          <button
            type="button"
            className={TEXT_BUTTON}
            onClick={() => onPreference({ monthlyTopUpAtomic: null })}
          >
            Stop
          </button>
        </div>
      )}
    </section>
  )
}
