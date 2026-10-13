import { type InAppUpFront, currentOpenInBrowserHref, upFrontCardCopy } from "@obsidion/passkey-web"
import { currentBrowserEscapeUrl } from "../lib/browserEscapeUrl"
import { GlassPill } from "./Chrome"
import { OpenInBrowser } from "./OpenInBrowser"
import { ReportErrorLink } from "./ReportError"

/**
 * What a browser the rule matched is told in place of the name form, before any passkey request:
 * the way out of an app's built-in browser, or the update a real but stale Chrome needs. Nothing
 * has failed, so there is no retry, and no way to try here. The report carries the user agent, the
 * one thing that can show a wrongly matched browser.
 */
export function InAppBrowserNotice({ mode, onBack }: { mode: InAppUpFront; onBack: () => void }) {
  // An update keeps the page in this browser, so its address carries no escape mark.
  const escapeUrl = currentBrowserEscapeUrl({ marked: mode !== "update" })
  const escapeHref = currentOpenInBrowserHref(escapeUrl)
  const copy = upFrontCardCopy(mode)
  return (
    <div className="lcw-result lcw-result--refusal" data-testid="in-app-notice">
      <h2>{copy.title}</h2>
      <p>{copy.line}</p>
      {escapeHref && (
        <OpenInBrowser href={escapeHref} url={escapeUrl} when="up_front" mode={mode} />
      )}
      <div className="lcw-result__actions">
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
