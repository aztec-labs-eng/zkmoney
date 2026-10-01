import type { ReactNode } from "react"
import { IN_APP_UP_FRONT_COPY as COPY, type InAppUpFront } from "@obsidion/passkey-web"
import { showReportableError } from "../../errors/errorModal"
import { OpenInBrowser } from "./OpenInBrowser"

/**
 * The way out of an app's built-in browser, shown in place of the passkey button before any
 * request. Nothing has failed, so there is no retry; "Try here anyway" is offered only where the
 * rule hedges. The report carries the user agent, the one thing that can show a wrongly matched
 * browser.
 */
export function InAppBrowserNotice({
  mode,
  onTryHere,
  exits,
  reportContext,
  testId = "in-app-notice",
}: {
  mode: InAppUpFront
  onTryHere: () => void
  exits?: ReactNode
  reportContext: string
  testId?: string
}) {
  return (
    <div className="ww-invite-spinner" data-testid={testId} data-mode={mode}>
      <h2 className="ww-passkey-refusal__title">{COPY.title[mode]}</h2>
      <p className="ww-paylink-summary__caption">{COPY.line}</p>
      <OpenInBrowser />
      {mode === "leave-or-try" && (
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-invite-pill"
          data-testid="in-app-try-here"
          onClick={onTryHere}
        >
          {COPY.tryAnyway}
        </button>
      )}
      {exits}
      <button
        type="button"
        className="zkm-btn-reset ww-invite__link ww-escape__report"
        data-testid="passkey-report"
        onClick={() =>
          showReportableError(
            Object.assign(new Error(navigator.userAgent), { name: "InAppBrowserNotice" }),
            reportContext,
            { title: "In-app browser notice" },
          )
        }
      >
        Report this issue
      </button>
    </div>
  )
}
