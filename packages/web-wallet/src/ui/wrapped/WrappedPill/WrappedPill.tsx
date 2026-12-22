import { useStore } from "@obsidion/front-core/react"
import { Icon, TextLink } from "@obsidion/web-ds"
import { useState } from "react"
import type { WrappedCampaign } from "@obsidion/wallet-features/wrapped/wrapped"
import copy from "@obsidion/wallet-features/wrapped/wrapped.copy"
import { useAnalytics } from "../../../lib/analytics"
import { useSession } from "../../../session/session"
import { Opened } from "../../parts/useScreenFlow"
import styles from "./WrappedPill.module.css"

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
  const { device } = useSession()
  const consented = useStore(device, (s) => s.analyticsConsent)
  const [posterFailed, setPosterFailed] = useState(false)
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
      {consented && (
        <Opened
          fire={() =>
            analytics.firstInPage("wrapped_shown") && analytics.fireEvent("wrapped_shown")
          }
        />
      )}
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
