import type { ReactNode } from "react"
import { IN_APP_UP_FRONT_COPY as COPY, type InAppUpFront } from "@obsidion/passkey-web"
import { useReport } from "../../errors/errorModal"
import type { InAppCardScreen } from "../../telemetry/inAppCardTelemetry"
import { OpenInBrowser } from "./OpenInBrowser/OpenInBrowser"
import { TextLink } from "@obsidion/web-ds"

export function InAppBrowserNotice({
  mode,
  exits,
  reportContext,
  testId = "in-app-notice",
}: {
  mode: InAppUpFront
  exits?: ReactNode
  reportContext: InAppCardScreen
  testId?: string
}) {
  const report = useReport()
  return (
    <div className="ww-invite-spinner" data-testid={testId}>
      <h2 className="ww-passkey-refusal__title">{COPY.title}</h2>
      <p className="ww-paylink-summary__caption">{COPY.line}</p>
      <OpenInBrowser mode={mode} telemetry={{ when: "up_front", screen: reportContext }} />
      {exits}
      <TextLink
        testId="passkey-report"
        onClick={() =>
          report(
            Object.assign(new Error(navigator.userAgent), { name: "InAppBrowserNotice" }),
            reportContext,
            { title: "In-app browser notice" },
          )
        }
        inline
        className="ww-escape__report"
      >
        Report this issue
      </TextLink>
    </div>
  )
}
