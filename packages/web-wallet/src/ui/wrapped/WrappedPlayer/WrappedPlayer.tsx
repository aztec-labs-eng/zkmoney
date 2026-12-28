import { bestEffort } from "@obsidion/core/errors"
import { Icon, PrimaryGradientButton, TextLink } from "@obsidion/web-ds"
import { useRef, useState } from "react"
import {
  depthsReached,
  playTime,
  wrappedPostUrl,
  type WatchedDepth,
  type WrappedCampaign,
} from "@obsidion/wallet-features/wrapped/wrapped"
import copy from "@obsidion/wallet-features/wrapped/wrapped.copy"
import { inviteLink } from "@obsidion/wallet-features/invite/inviteLink"
import { useInvite } from "@obsidion/wallet-features/flows/invite/useInvite"
import { useSession } from "../../../session/session"
import { useAnalytics } from "../../../lib/analytics"
import { fmt } from "../../../lib/fmt"
import { Modal } from "../../parts/Modal"
import { SheetHeader } from "../../parts/SheetHeader/SheetHeader"
import { useDomLayoutEffect } from "../../parts/useDomEffect"
import styles from "./WrappedPlayer.module.css"

const reducedMotion = () => !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches

/**
 * The 2026 Wrapped video (Paper Pi5: iJMV and iJVY on a desktop, iK7V and iK8H on a phone), in a
 * dialog over Accounts on a desktop and on the whole screen of a phone. The press that opened it
 * lets it start with sound. With reduced motion it opens paused on the video's 2026 frame, and Play
 * starts it from the beginning. Share on X and Close sit under it, and closing keeps the pill.
 */
export function WrappedPlayer({
  campaign,
  onClose,
}: {
  campaign: WrappedCampaign
  onClose: () => void
}) {
  const analytics = useAnalytics()
  const { code } = useInvite(useSession())
  const video = useRef<HTMLVideoElement>(null)
  /** The depths this opening has reported. */
  const watched = useRef(new Set<WatchedDepth>())
  /** Paused on the 2026 frame until the first Play. */
  const [still, setStill] = useState(reducedMotion)
  const [playing, setPlaying] = useState(false)
  const [ended, setEnded] = useState(false)
  const [muted, setMuted] = useState(false)
  const [failed, setFailed] = useState(false)
  /** Each Play after a failed load mounts a fresh video and plays it. */
  const [attempt, setAttempt] = useState(0)
  const [at, setAt] = useState(0)
  const [length, setLength] = useState(0)

  // Before paint, while the press that opened it still counts as the gesture that allows sound.
  useDomLayoutEffect(() => {
    if (!still && video.current) void bestEffort("unknown", video.current.play())
  }, [still, attempt])

  const play = () => {
    if (failed) {
      setFailed(false)
      setStill(false)
      setAttempt((n) => n + 1)
      return
    }
    const el = video.current
    if (!el) return
    if (still || ended) el.currentTime = 0
    // Off the still, the effect above plays it.
    if (still) setStill(false)
    else void bestEffort("unknown", el.play())
  }
  const reach = (played: number) => {
    for (const depth of depthsReached(played, watched.current)) {
      watched.current.add(depth)
      analytics.fireEvent("wrapped_watched", { depth })
    }
  }
  const share = () => {
    analytics.fireEvent("wrapped_shared")
    window.open(
      wrappedPostUrl(campaign, code && `https://${inviteLink(code, location.hostname)}`),
      "_blank",
      "noopener",
    )
  }

  return (
    <Modal variant="bare" label={copy.title} onClose={onClose} className={styles.sheet}>
      <SheetHeader
        title={
          <>
            <span aria-hidden>{copy.titleShown}</span>
            <span className={styles.named}>{copy.title}</span>
          </>
        }
        onClose={onClose}
        align="start"
        className={styles.head}
      />
      <div className={styles.body}>
        <div className={styles.stage} data-testid="wrapped-player">
          {failed ? (
            <div className={styles.fallback}>
              <button
                type="button"
                className={`zkm-btn-reset ${styles.retry}`}
                aria-label={copy.retry}
                onClick={play}
              >
                <Icon name="play-fill" size={32} />
              </button>
              <p className={styles.failed} role="status">
                {copy.failed}
              </p>
            </div>
          ) : (
            <video
              ref={video}
              className={styles.video}
              src={campaign.videoUrl}
              crossOrigin="anonymous"
              preload="metadata"
              playsInline
              muted={muted}
              onLoadedMetadata={(e) => {
                setLength(e.currentTarget.duration)
                if (still) e.currentTarget.currentTime = campaign.stillAt
              }}
              onTimeUpdate={(e) => {
                if (still) return
                const { currentTime, duration } = e.currentTarget
                setAt(currentTime)
                if (duration > 0) reach(currentTime / duration)
              }}
              onPlay={() => {
                setPlaying(true)
                setEnded(false)
              }}
              onPause={() => setPlaying(false)}
              onEnded={() => {
                setEnded(true)
                reach(1)
              }}
              onVolumeChange={(e) => setMuted(e.currentTarget.muted)}
              onError={() => {
                analytics.fireEvent("wrapped_failed", { attempt: attempt === 0 ? "1" : "2+" })
                setFailed(true)
                setPlaying(false)
              }}
            />
          )}
          <button
            type="button"
            className={`zkm-btn-reset ${styles.close}`}
            aria-label={copy.close}
            onClick={onClose}
          >
            <Icon name="x" size={20} />
          </button>
          <div className={styles.controls}>
            {ended ? (
              <button type="button" className={`zkm-btn-reset ${styles.again}`} onClick={play}>
                <Icon name="arrow-counter-clockwise" size={20} />
                {copy.again}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className={`zkm-btn-reset ${styles.control}`}
                  aria-label={failed ? copy.retry : playing ? copy.pause : copy.play}
                  onClick={() => (playing ? video.current?.pause() : play())}
                >
                  <Icon name={playing ? "pause-fill" : "play-fill"} size={20} />
                </button>
                <span className={styles.progress} aria-hidden>
                  <span
                    className={styles.played}
                    style={{ width: `${length > 0 ? (at / length) * 100 : 0}%` }}
                  />
                </span>
                <span className={styles.time}>
                  {fmt(copy.time, { elapsed: playTime(at), total: playTime(Math.round(length)) })}
                </span>
              </>
            )}
            <button
              type="button"
              className={`zkm-btn-reset ${styles.control} ${styles.sound}`}
              aria-label={muted ? copy.unmute : copy.mute}
              onClick={() => {
                if (video.current) video.current.muted = !muted
              }}
              disabled={failed}
            >
              <Icon name={muted ? "speaker-x" : "speaker-high"} size={20} />
            </button>
          </div>
        </div>
        <div className={styles.actions}>
          <PrimaryGradientButton
            title={copy.shareShown}
            trailingIcon="x-logo"
            ariaLabel={copy.share}
            onClick={share}
            testId="wrapped-share"
          />
          <TextLink className={styles.closeLink} onClick={onClose}>
            {copy.close}
          </TextLink>
        </div>
      </div>
    </Modal>
  )
}
