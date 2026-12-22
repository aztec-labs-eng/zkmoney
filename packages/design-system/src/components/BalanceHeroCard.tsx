import type { ReactNode } from "react"
import { HomeQuickActionsRow, type HomeQuickAction } from "./Buttons"
import { Shimmer, SkeletonBlock } from "./Effects"

export interface BalanceHeroCardProps {
  amount: string
  fraction?: string
  caption?: ReactNode
  captionTone?: "default" | "positive"
  loading?: boolean
  busy?: boolean
  amountTestId?: string
  actions: HomeQuickAction[]
  children?: ReactNode
}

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
        </div>
        <HomeQuickActionsRow actions={actions} size="lg" className="zkm-balance-hero__actions" />
      </div>
      {children}
    </section>
  )
}
