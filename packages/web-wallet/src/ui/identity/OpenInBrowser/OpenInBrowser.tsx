import { useAnalytics } from "../../../lib/analytics"
import { useLocation } from "react-router-dom"
import { useStore } from "@obsidion/front-core/react"
import {
  type InAppUpFront,
  OPEN_IN_BROWSER_COPY as COPY,
  PLAY_STORE_CHROME_URL,
  UPDATE_CHROME_COPY as UPDATE,
  currentAppDropsOpenLink,
  currentOpenInBrowserHref,
} from "@obsidion/passkey-web"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { useCopy } from "../../parts/hooks"
import { Opened } from "../../parts/useScreenFlow"
import words from "@obsidion/wallet-features/identity/OpenInBrowser/OpenInBrowser.copy"
import styles from "./OpenInBrowser.module.css"
import { hasConnectStash } from "@obsidion/wallet-features/connectStash"
import { peekClaimStash } from "@obsidion/front-core"
import { tabStash } from "../../../platform/storage/tabStash"
import { useSession } from "../../../session/session"
import type { Landing } from "../../../lib/trafficSource"
import {
  inAppCardShown,
  inAppCardTapped,
  type InAppCardContext,
} from "../../../telemetry/inAppCardTelemetry"

const REOPEN = "Open the link you were sent again, in your phone's browser."
const REOPEN_AFTER_HINT = "Or open the link you were sent again, in your phone's browser."

type WayOut =
  | { kind: "none" }
  | { kind: "hint" }
  | { kind: "reopen" }
  | { kind: "link"; href: string; url: string }

/**
 * What a way out to the phone's browser can carry. A built link is the address without its
 * fragment, and the past-user check again when this tab passed one; the app's own menu opens the
 * whole address; nothing carries this browser's storage or router memory, so there only the link
 * the user was sent can start again.
 */
function wayOut(
  landing: Landing,
  path: string | undefined,
  routerState: unknown,
  grant: string | undefined,
  handOff: (url: string) => string,
): WayOut {
  const { origin, pathname, search, hash } = window.location
  const url = landing.withSource(handOff(`${origin}${path ?? `${pathname}${search}`}`))
  const href = currentOpenInBrowserHref(url)
  if (!href) return { kind: "none" }
  if (hash || new URLSearchParams(search).get("next")?.includes("#")) return { kind: "hint" }
  if (routerState != null || peekClaimStash(tabStash) || hasConnectStash(tabStash) || grant) {
    return { kind: "reopen" }
  }
  return { kind: "link", href, url }
}

export type EscapeRetry = { onClick: () => void; busy: boolean; testId: string }

/**
 * The way out of an app's built-in browser, shown from the start beside the refusal, then the
 * refusal's retry: a pill once a way out to the browser leads. `path` names the wallet page
 * to open there instead of this one. `mode` is the up-front card's (`InAppUpFront`). `telemetry`
 * counts the way out, once it renders, and its taps; without it nothing is counted.
 */
export function OpenInBrowser({
  path,
  retry,
  mode = "leave",
  telemetry,
}: {
  path?: string
  retry?: EscapeRetry
  mode?: InAppUpFront
  telemetry?: InAppCardContext
}) {
  const analytics = useAnalytics()
  const { state } = useLocation()
  const { signup, page, pastUser } = useSession()
  const verified = useStore(pastUser.state, (p) => p.verified)
  const way = wayOut(
    analytics.landing,
    path,
    state,
    signup.pageGrantToken(new URL(window.location.href)),
    (url) => pastUser.handOff(url, verified),
  )
  const linkDropped = currentAppDropsOpenLink()
  const { copied, failed: copyFailed, copy } = useCopy(page)
  const counted = telemetry && way.kind !== "none" ? telemetry : undefined

  const copyLink = async (url: string) => {
    if (counted) inAppCardTapped(analytics, counted, "copy_link")
    await copy(url)
  }
  const copyLabel = copied ? COPY.copied : COPY.copyLink
  const status = (
    <p className={styles.status} aria-live="polite">
      {copied ? COPY.copiedStatus : copyFailed ? COPY.copyFailed : ""}
    </p>
  )
  const copyPill = (url: string) => (
    <button
      type="button"
      className="zkm-btn-reset zkm-pressable ww-invite-pill"
      onClick={() => void copyLink(url)}
    >
      {copyLabel}
    </button>
  )

  return (
    <>
      {/* Routing may have dropped the landing's stamp; the app's own menu opens the address bar. */}
      {way.kind !== "none" && <Opened key={way.kind} fire={() => analytics.landing.stamp()} />}
      {/* Counted once per card and screen. */}
      {counted && (
        <Opened
          key={`${counted.when}:${counted.screen}`}
          fire={() => inAppCardShown(analytics, counted)}
        />
      )}
      {way.kind !== "none" && (
        <div className={styles.escape} data-testid="open-in-browser" data-escape={way.kind}>
          {way.kind === "link" && linkDropped ? (
            <>
              <p className={styles.hint}>{COPY.xMenuAlone}</p>
              <p className={styles.hint}>{COPY.xCopy}</p>
              <p className={styles.url}>{way.url}</p>
              {copyPill(way.url)}
              {status}
            </>
          ) : way.kind === "link" ? (
            <>
              <a
                className={`zkm-pressable zkm-primary-btn zkm-primary-btn--gradient ${styles.open}`}
                data-testid="open-in-browser-link"
                href={way.href}
                onClick={() => counted && inAppCardTapped(analytics, counted, "open_link")}
              >
                <span className="zkm-primary-btn__label">{COPY.open}</span>
              </a>
              <p className={styles.hint}>{COPY.hint}</p>
              <p className={styles.url}>{way.url}</p>
              {copyPill(way.url)}
              {status}
            </>
          ) : (
            <>
              {way.kind === "hint" && (
                <p className={styles.hint}>{linkDropped ? COPY.xMenuAlone : COPY.hintAlone}</p>
              )}
              <p className={styles.hint}>{way.kind === "hint" ? REOPEN_AFTER_HINT : REOPEN}</p>
            </>
          )}
          {mode === "leave-or-update" && (
            <p className={styles.hint}>
              {UPDATE.maybeBefore}
              <a
                className="ww-invite__link"
                data-testid="update-chrome-maybe"
                href={PLAY_STORE_CHROME_URL}
                onClick={() => counted && inAppCardTapped(analytics, counted, "update_link")}
              >
                {UPDATE.maybeLink}
              </a>
              {UPDATE.maybeAfter}
            </p>
          )}
        </div>
      )}
      {retry &&
        (way.kind === "link" ? (
          <button
            type="button"
            className="zkm-btn-reset zkm-pressable ww-invite-pill"
            data-testid={retry.testId}
            disabled={retry.busy}
            onClick={retry.onClick}
          >
            {words.retry}
          </button>
        ) : (
          <PrimaryGradientButton
            title={words.retry}
            testId={retry.testId}
            isLoading={retry.busy}
            onClick={retry.onClick}
          />
        ))}
    </>
  )
}
