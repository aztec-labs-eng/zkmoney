/**
 * The page a run shows while it works: the ring, a banner, the stepper and a footer. Upgrading
 * (Figma 389:31309, 409:34464), Withdrawing (392:2569, 392:2757, 424:2798), Approve in wallet
 * (392:3204) and S2 Finish your upgrade (401:2054) are all this page with different words.
 */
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
  heroIcon,
  title,
  body,
  banner,
  header,
  steps,
  footer,
  notify,
  action,
  testId,
}: {
  account: CutoverAccount
  /** The ring; absent for the stopped run, which shows a warning badge instead. */
  percent?: number
  caption?: string
  heroIcon?: string
  title: string
  body: string
  banner?: ProgressBanner
  header: DetailRow
  steps: Step[]
  /** The footer line. */
  footer?: string
  /** The footer's "Notify me when ready" button, on phones. */
  notify?: { label: string; done: boolean; onClick: () => void }
  /** The primary action under the steps (S2's Resume). */
  action?: { label: string; onClick: () => void; testId?: string }
  testId?: string
}) {
  return (
    <CutoverPage
      account={account}
      testId={testId}
      center
      footer={
        notify ? (
          <PrimaryGradientButton
            title={notify.label}
            leadingIcon="bell"
            isDisabled={notify.done}
            testId="cutover-notify"
            onClick={notify.onClick}
          />
        ) : footer ? (
          <span className="ww-cutover__caption">{footer}</span>
        ) : undefined
      }
    >
      {percent === undefined ? (
        <Badge icon={heroIcon ?? "alert-triangle"} tone="warn" />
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
  )
}
