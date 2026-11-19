import type { ReactNode } from "react"
import { HomeQuickActionsRow, type HomeQuickAction } from "./Buttons"
import { Shimmer, SkeletonBlock } from "./Effects"
import { PillButton, type PillButtonProps } from "./PillButton"

/** One of the page's main pair under the amount, as New payment or Add funds. */
export type BalanceHeroButton = Pick<PillButtonProps, "label" | "onClick" | "tone" | "testId">

export interface BalanceHeroCardProps {
  /** The whole part, such as "$17,226". */
  amount: string
  /** The fraction beside it, such as ".9552". */
  fraction?: string
  /** Under the amount. */
  caption?: ReactNode
  /** "positive" colors the caption green, for what an account earns. */
  captionTone?: "default" | "positive"
  /** No figure yet: a shimmering placeholder of the amount's size, marked busy. */
  loading?: boolean
  /** A known figure still being read: the amount shimmers and is marked busy. */
  busy?: boolean
  amountTestId?: string
  /** The tiles on the right, at size "lg". */
  actions?: HomeQuickAction[]
  /**
   * In place of `actions`: large capsules under the amount, and no card around the figure, as the
   * Wallet page's New payment and Add funds.
   */
  buttons?: readonly BalanceHeroButton[]
  /** Full width, under the balance. */
  children?: ReactNode
}

/** The page's total, its caption and its actions: tiles on one card, or capsules under the amount. */
export function BalanceHeroCard({
  amount,
  fraction,
  caption,
  captionTone = "default",
  loading,
  busy,
  amountTestId,
  actions = [],
  buttons,
  children,
}: BalanceHeroCardProps) {
  return (
    <section className={buttons ? "zkm-balance-hero zkm-balance-hero--plain" : "zkm-balance-hero"}>
      <div className="zkm-balance-hero__row">
        <div className="zkm-balance-hero__stats" aria-busy={loading || busy || undefined}>
          {loading ? (
            <Shimmer className="zkm-balance-hero__placeholder">
              <SkeletonBlock width="100%" height={58} radius={12} style={{ height: "100%" }} />
            </Shimmer>
          ) : (
            <p
              className={
                busy ? "zkm-balance-hero__amount zkm-glyph-shimmer" : "zkm-balance-hero__amount"
              }
              aria-busy={busy || undefined}
              data-testid={amountTestId}
            >
              <span className="zkm-balance-hero__whole">{amount}</span>
              {fraction && <span className="zkm-balance-hero__fraction">{fraction}</span>}
            </p>
          )}
          {caption !== undefined && (
            <div
              className={
                captionTone === "positive"
                  ? "zkm-balance-hero__caption zkm-balance-hero__caption--positive"
                  : "zkm-balance-hero__caption"
              }
            >
              {caption}
            </div>
          )}
          {buttons && (
            <div className="zkm-balance-hero__buttons">
              {buttons.map((button) => (
                <PillButton key={button.label} size="lg" {...button} />
              ))}
            </div>
          )}
        </div>
        {!buttons && (
          <HomeQuickActionsRow actions={actions} size="lg" className="zkm-balance-hero__actions" />
        )}
      </div>
      {children}
    </section>
  )
}
