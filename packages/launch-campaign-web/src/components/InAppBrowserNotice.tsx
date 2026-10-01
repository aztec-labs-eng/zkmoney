import {
  IN_APP_UP_FRONT_COPY as COPY,
  type InAppUpFront,
  currentOpenInBrowserHref,
} from "@obsidion/passkey-web"
import { currentBrowserEscapeUrl } from "../lib/browserEscapeUrl"
import { inAppCardTapped } from "../lib/inAppPings"
import { GlassPill } from "./Chrome"
import { OpenInBrowser } from "./OpenInBrowser"
import { ReportErrorLink } from "./ReportError"

/**
 * The way out of an app's built-in browser, shown in place of the name form before any passkey
 * request. Nothing has failed, so there is no retry; "Try here anyway" is offered only where the
 * rule hedges. The report carries the user agent, the one thing that can show a wrongly matched
 * browser.
 */
export function InAppBrowserNotice({
  mode,
  onTryHere,
  onBack,
}: {
  mode: InAppUpFront
  onTryHere: () => void
  onBack: () => void
}) {
  const escapeUrl = currentBrowserEscapeUrl()
  const escapeHref = currentOpenInBrowserHref(escapeUrl)
  return (
    <div className="lcw-result lcw-result--refusal" data-testid="in-app-notice" data-mode={mode}>
      <h2>{COPY.title[mode]}</h2>
      <p>{COPY.line}</p>
      {escapeHref && <OpenInBrowser href={escapeHref} url={escapeUrl} when="up_front" />}
      <div className="lcw-result__actions">
        {mode === "leave-or-try" && (
          <GlassPill
            onClick={() => {
              inAppCardTapped("up_front", "try_anyway")
              onTryHere()
            }}
          >
            {COPY.tryAnyway}
          </GlassPill>
        )}
        <GlassPill onClick={onBack}>Back</GlassPill>
      </div>
      <ReportErrorLink
        context="campaign:reserve"
        title="In-app browser notice"
        error={navigator.userAgent}
      />
    </div>
  )
}
