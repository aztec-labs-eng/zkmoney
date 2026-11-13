import type { ReactNode } from "react"
import { HomeQuickActionsRow, type HomeQuickAction } from "./Buttons"
import { SkeletonBlock } from "./Effects"

export interface BalanceHeroCardProps {
  /** The whole part, such as "$17,226". */
  amount: string
  /** The fraction beside it, such as ".9552". */
  fraction?: string
  /** Under the amount. */
  caption?: ReactNode
  /** "positive" colors the caption green, for what an account earns. */
  captionTone?: "default" | "positive"
  /** Shows a skeleton in place of the amount. */
  loading?: boolean
  /** Dims the amount and marks it busy, while it syncs. */
  busy?: boolean
  amountTestId?: string
  /** The tiles on the right, at size "lg". */
  actions: HomeQuickAction[]
  /** Full width, under the balance. */
  children?: ReactNode
}

/** The page's total, its caption and its action tiles on one card. */
export function BalanceHeroCard({
  amount,
  fraction,
  caption,
  captionTone = "default",
  loading,
  busy,
  amountTestId,
  actions,
  children,
}: BalanceHeroCardProps) {
  return (
    <section className="zkm-balance-hero">
      <div className="zkm-balance-hero__row">
        <div className="zkm-balance-hero__stats">
          {loading ? (
            <SkeletonBlock width={220} height={58} radius={12} />
          ) : (
            <p
              className={
                busy
                  ? "zkm-balance-hero__amount zkm-balance-hero__amount--busy"
                  : "zkm-balance-hero__amount"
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
        </div>
        <HomeQuickActionsRow actions={actions} size="lg" className="zkm-balance-hero__actions" />
      </div>
      {children}
    </section>
  )
}
