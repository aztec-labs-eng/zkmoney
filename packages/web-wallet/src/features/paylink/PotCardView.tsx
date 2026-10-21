import type { ReactNode } from "react"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { money, sanitizePotName } from "@obsidion/front-core"
import type { PaylinkParams } from "@obsidion/sdk"
import { GradientInitialAvatar } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { approvalsNeeded } from "./potProposals"
import { ProgressBar } from "./ProgressBar"
import type { PotCardNumbers } from "./potCard"

/** "2 of 3 approve payouts", or "@ana approves payouts" for a creator-only pot. */
export function potOwnersLine(params: PaylinkParams): string {
  const count = params.members?.length ?? 0
  if (params.potMode === "creator-only")
    return `@${params.memberTags?.[0] ?? "creator"} approves payouts`
  return `${approvalsNeeded("multisig", params.potThreshold ?? 1)} of ${count} approve payouts`
}

/** A pot as anyone with its link sees it: what it raised, toward what, and who controls it. */
export function PotCardView({
  params,
  numbers,
  error,
  compact,
  unread,
  children,
}: {
  params: PaylinkParams
  numbers?: PotCardNumbers
  error?: string
  /** The 480px card: owners as one avatar row. */
  compact?: boolean
  /** Shown for the amount where this view cannot read it. */
  unread?: string
  children?: ReactNode
}) {
  const decimals = tokenDecimalsForNetwork(getConfig().network)
  const title = sanitizePotName(params.name) ?? "Pot"
  const tags = params.memberTags ?? []
  const goal = params.potGoal
  const raised = numbers?.raised
  const percent = goal && raised !== undefined ? Number((raised * 100n) / goal) : 0
  const count = numbers?.contributions
  return (
    <div className="ww-pot-card-view" data-testid="pot-card">
      <div className="ww-pot-hero" style={{ padding: 0, gap: 4 }}>
        <span className="ww-pot-hero__label">{title}</span>
        {tags[0] && <span className="ww-pot-hero__sub">Raising for @{tags[0]}</span>}
        <span className="ww-pot-hero__amount" data-testid="pot-card-raised">
          {raised === undefined ? (error ? "Unavailable" : unread ?? "…") : money(raised, decimals)}
        </span>
        {goal && (
          <span
            className="ww-pot-hero__sub"
            data-tone={raised !== undefined && raised >= goal ? "green" : undefined}
          >
            {raised !== undefined && raised >= goal ? "Goal reached · " : ""}
            {raised === undefined ? "" : `${money(raised, decimals)} of `}
            {money(goal, decimals)} goal
          </span>
        )}
        <span className="ww-pot-hero__sub">
          {count === undefined
            ? ""
            : `${count} ${count === 1 ? "contribution" : "contributions"} · `}
          {!params.potArrivalPortal
            ? "Donations are private"
            : numbers?.apy !== undefined
            ? `Earning ${(numbers.apy * 100).toFixed(1)}% a year in savings`
            : "Earns savings"}
        </span>
      </div>
      {goal && (
        <div style={{ marginTop: 12 }}>
          <ProgressBar percent={percent} />
        </div>
      )}
      <div style={{ marginTop: 14 }}>
        <div className="ww-pot-label" style={{ marginBottom: 10 }}>
          <span className="ww-pot-hero__label">Owners · {potOwnersLine(params)}</span>
        </div>
        <div
          className={compact ? "ww-pot-card-view__owners" : "ww-pay__summary"}
          style={compact ? undefined : { gap: 12, padding: 14, borderRadius: 20 }}
        >
          {tags.map((tag, i) =>
            compact ? (
              <span key={i} title={`@${tag}`}>
                <GradientInitialAvatar name={tag} size={28} />
              </span>
            ) : (
              <div className="ww-pot-row" key={i}>
                <span className="ww-pot-row__lead">
                  <GradientInitialAvatar name={tag} size={28} />
                  <span className="ww-pot-row__who">@{tag}</span>
                </span>
              </div>
            ),
          )}
          {compact && (
            <span className="ww-pot-hint">{tags.map((tag) => `@${tag}`).join(", ")}</span>
          )}
        </div>
      </div>
      {children}
    </div>
  )
}
