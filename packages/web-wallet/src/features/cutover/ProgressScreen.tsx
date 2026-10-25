/**
 * The page a run shows while it works: the ring, a banner, the stepper and a footer. Upgrading
 * (Figma 389:31309, 409:34464) and S2 Finish your upgrade (401:2054) are this page with different
 * words.
 */
import type { ReactNode } from "react"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import {
  Badge,
  Banner,
  CutoverPage,
  Lead,
  ProgressRing,
  Stepper,
  Title,
  type CutoverAccount,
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
  title,
  body,
  banner,
  header,
  steps,
  footer,
  action,
  onBack,
  overlay,
  testId,
}: {
  account?: CutoverAccount
  /** The ring; absent for a stopped run, which shows a warning badge instead. */
  percent?: number
  caption?: string
  title: string
  body: string
  banner?: ProgressBanner
  header: DetailRow
  steps: Step[]
  /** The footer line. */
  footer?: string
  /** The primary action under the steps (S2's Resume). */
  action?: { label: string; onClick: () => void; testId?: string }
  onBack?: () => void
  /** A sheet over the page. */
  overlay?: ReactNode
  testId?: string
}) {
  return (
    <>
      <CutoverPage
        account={account}
        onBack={onBack}
        testId={testId}
        center
        footer={footer ? <span className="ww-cutover__caption">{footer}</span> : undefined}
      >
        {percent === undefined ? (
          <Badge icon="alert-triangle" tone="warn" />
        ) : (
          <ProgressRing percent={percent} caption={caption} />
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
