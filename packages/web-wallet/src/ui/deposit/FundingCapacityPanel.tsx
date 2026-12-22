import type { ReactNode } from "react"
import { Icon, TextLink } from "@obsidion/web-ds"
import { InfoButton } from "../parts/InfoButton/InfoButton"
import type { FundingCapacityView } from "@obsidion/wallet-features/limits/fundingCapacity"
import { CAPACITY_CHECKING } from "@obsidion/wallet-features/limits/limitsCopy"
import copy from "@obsidion/wallet-features/deposit/FundingCapacityPanel.copy"

const TONE_ICON: Record<FundingCapacityView["tone"], string | undefined> = {
  ok: "check-circle",
  warn: "alert-triangle",
  blocked: "alert-circle",
  checking: undefined,
}

export function FundingCapacityPanel({
  view,
  onRetry,
  onUseAvailable,
  onAboutLimits,
  detail,
}: {
  view: FundingCapacityView
  onRetry: () => void
  onUseAvailable?: (amount: string) => void
  onAboutLimits?: () => void
  detail?: ReactNode
}) {
  const status =
    view.tone === "checking" ? CAPACITY_CHECKING : view.canFund ? view.detailText : view.statusText
  const shown = (view.tone !== "ok" && !!status) || !!detail
  const icon = TONE_ICON[view.tone]
  const useAvailable = view.availableAmount && onUseAvailable
  return (
    <section
      className={`ww-capacity ww-capacity--${view.tone}${shown ? "" : " ww-capacity--quiet"}`}
      aria-label={copy.region}
      data-testid="funding-capacity-panel"
      data-tone={view.tone}
    >
      <div className="ww-capacity__line">
        <p className="ww-capacity__status" role="status" data-testid="funding-capacity-status">
          {shown && view.tone !== "ok" && status && (
            <>
              {icon && <Icon name={icon} size={14} />}
              <span>{status}</span>
            </>
          )}
        </p>
        {shown && onAboutLimits && (
          <InfoButton label={copy.about} outline onClick={onAboutLimits} />
        )}
      </div>
      {shown && (
        <>
          {!view.canFund && view.detailText && <p className="ww-limits__note">{view.detailText}</p>}
          {detail}
          {(view.offerRetry || useAvailable) && (
            <div className="ww-capacity__actions">
              {view.offerRetry && (
                <TextLink onClick={onRetry} testId="funding-capacity-retry" inline>
                  {copy.checkAgain}
                </TextLink>
              )}
              {useAvailable && (
                <TextLink
                  onClick={() => onUseAvailable(view.availableAmount!)}
                  testId="funding-capacity-use-available"
                  inline
                >
                  {copy.useAvailable}
                </TextLink>
              )}
            </div>
          )}
        </>
      )}
    </section>
  )
}
