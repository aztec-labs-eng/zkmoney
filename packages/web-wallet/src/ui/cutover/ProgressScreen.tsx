import type { ReactNode } from "react"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { usePhoneLayout } from "../parts/usePhoneLayout"
import { upgradingCopy } from "@obsidion/wallet-features/cutover/cutoverCopy"
import { armNotify, notifySupported, useNotifyArmed } from "../../platform/notify"
import type { CutoverAccount } from "@obsidion/wallet-features/flows/cutover/cutoverAccount"
import {
  Badge,
  Banner,
  CutoverPage,
  Lead,
  ProgressRing,
  Stepper,
  TextButton,
  Title,
  type DetailRow,
  type Step,
} from "./parts"

export interface ProgressBanner {
  tone: "warn" | "ok"
  title: string
  body: string
}

export function ProgressScreen({
  account,
  percent,
  caption,
  tip,
  spin,
  title,
  body,
  banner,
  header,
  steps,
  footer,
  action,
  notify: notifyAsked,
  overlay,
  testId,
}: {
  account?: CutoverAccount
  percent?: number
  caption?: string
  tip?: string
  spin?: boolean
  title: string
  body: string
  banner?: ProgressBanner
  header?: DetailRow
  steps: Step[]
  footer?: string
  action?: { label: string; onClick: () => void; testId?: string }
  notify?: boolean
  overlay?: ReactNode
  testId?: string
}) {
  const phone = usePhoneLayout()
  const notify = notifyAsked && notifySupported()
  const armed = useNotifyArmed()
  const label = armed ? upgradingCopy.notified : upgradingCopy.notify
  return (
    <>
      <CutoverPage
        account={account}
        testId={testId}
        center
        footer={
          notify && phone ? (
            <PrimaryGradientButton
              title={label}
              leadingIcon="bell"
              isDisabled={armed}
              testId="cutover-notify"
              onClick={armNotify}
            />
          ) : notify ? (
            <TextButton disabled={armed} testId="cutover-notify" onClick={armNotify}>
              {label}
            </TextButton>
          ) : footer ? (
            <span className="ww-cutover__caption">{footer}</span>
          ) : undefined
        }
      >
        {percent === undefined ? (
          <Badge icon="alert-triangle" tone="warn" />
        ) : (
          <ProgressRing percent={percent} caption={caption} tip={tip} spin={spin} />
        )}
        <div className="ww-cutover__intro">
          <Title>{title}</Title>
          <Lead>{body}</Lead>
        </div>
        {banner && <Banner tone={banner.tone} title={banner.title} body={banner.body} />}
        <Stepper header={header} steps={steps} />
        {action && (
          <PrimaryGradientButton
            title={action.label}
            testId={action.testId}
            onClick={action.onClick}
          />
        )}
      </CutoverPage>
      {overlay}
    </>
  )
}
