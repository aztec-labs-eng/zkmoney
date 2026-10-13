import type { ReactNode } from "react"
import { type InAppUpFront, upFrontCardCopy } from "@obsidion/passkey-web"
import { showReportableError } from "../../errors/errorModal"
import { OpenInBrowser } from "./OpenInBrowser"

/**
 * What a browser the rule matched is told in place of the passkey button, before any request: the
 * way out of an app's built-in browser, or the update a real but stale Chrome needs. Nothing has
 * failed, so there is no retry, and no way to try here. The report carries the user agent, the one
 * thing that can show a wrongly matched browser.
 */
export function InAppBrowserNotice({
  mode,
  exits,
  reportContext,
  testId = "in-app-notice",
}: {
  mode: InAppUpFront
  exits?: ReactNode
  reportContext: string
  testId?: string
}) {
  const copy = upFrontCardCopy(mode)
  return (
    <div className="ww-invite-spinner" data-testid={testId}>
      <h2 className="ww-passkey-refusal__title">{copy.title}</h2>
      <p className="ww-paylink-summary__caption">{copy.line}</p>
      <OpenInBrowser mode={mode} />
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
