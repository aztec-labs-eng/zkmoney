import { Icon, TextLink } from "@obsidion/web-ds"
import { useState } from "react"
import type { WrappedCampaign } from "@obsidion/wallet-features/wrapped/wrapped"
import copy from "@obsidion/wallet-features/wrapped/wrapped.copy"
import { useAnalytics } from "../../../lib/analytics"
import { useOpened } from "../../parts/useScreenFlow"
import styles from "./WrappedPill.module.css"

/**
 * The 2026 Wrapped pill on Accounts (Paper Pi5, iL93 and iLE9): the video's 2026 strip, the title,
 * Watch video and Dismiss. A press anywhere but Dismiss opens the player. Short of room, Watch video
 * keeps only its Play glyph. `shimmer` sweeps one light across it as it appears.
 */
export function WrappedPill({
  campaign,
  phone,
  shimmer,
  onShimmered,
  onWatch,
  onDismiss,
}: {
  campaign: WrappedCampaign
  phone: boolean
  shimmer: boolean
  onShimmered: () => void
  onWatch: () => void
  onDismiss: () => void
}) {
  const analytics = useAnalytics()
  const [posterFailed, setPosterFailed] = useState(false)
  useOpened(() => analytics.firstInPage("wrapped_shown") && analytics.fireEvent("wrapped_shown"))
  return (
    <div
      className={["zkm-on-brand", styles.pill, phone && styles.phone, shimmer && styles.shimmer]
        .filter(Boolean)
        .join(" ")}
      onAnimationEnd={(e) => {
        if (e.target === e.currentTarget) onShimmered()
      }}
      data-testid="wrapped-pill"
    >
      {posterFailed ? (
        <span className={`${styles.poster} ${styles.fallback}`}>
          <Icon name="play-fill" size={14} />
        </span>
      ) : (
        <img
          className={styles.poster}
          src={campaign.posterUrl}
          alt=""
          onError={() => setPosterFailed(true)}
        />
      )}
      <span className={styles.title}>
        <span aria-hidden>{copy.titleShown}</span>
        <span className={styles.named}>{copy.title}</span>
      </span>
      <TextLink
        className={styles.watch}
        leadingIcon="play-fill"
        ariaLabel={copy.watch}
        onClick={onWatch}
        testId="wrapped-watch"
      >
        <span className={styles.label}>{copy.watch}</span>
      </TextLink>
      <button
        type="button"
        className={`zkm-btn-reset ${styles.dismiss}`}
        aria-label={copy.dismiss}
        onClick={(e) => {
          e.stopPropagation()
          onDismiss()
        }}
      >
        <Icon name="x" size={16} />
      </button>
    </div>
  )
}
