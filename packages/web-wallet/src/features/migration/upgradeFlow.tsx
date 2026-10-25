/** The upgrade's screens (Figma "Migration" page, LobEQ1bmcPDw0ahexKy1iI). */
import type { ReactNode } from "react"
import type { MetadataMigrationPhase } from "@obsidion/front-core"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import doneBadge from "../../assets/cutover/done-badge.png"
import { usdAtomicFloor } from "../../ui/format"
import {
  chooseCopy,
  finishCopy,
  stoppedCopy,
  upgradeDoneCopy,
  upgradingCopy,
} from "../cutover/cutoverCopy"
import {
  Badge,
  BalanceCard,
  CutoverPage,
  DetailsCard,
  Eyebrow,
  Fact,
  Lead,
  Pills,
  TextButton,
  Title,
  type Step,
} from "../cutover/parts"
import { cutoverAccount } from "../cutover/account"
import { SLOW_AFTER_MS, useElapsed } from "../cutover/elapsed"
import { ProgressScreen } from "../cutover/ProgressScreen"
import { LeaveSheet, MoveFundsSheet, WorkingSheet } from "../cutover/sheets"
import { upgradeProgress } from "../cutover/upgradeProgress"

/** Where a run step stands. */
export type StepState = "done" | "active" | "todo" | "failed"

/** Spendable and Savings, in base units; undefined while not read. */
export interface UpgradeBalance {
  main?: bigint
  savings?: bigint
}

const usd = (amount: bigint | undefined) => (amount === undefined ? "…" : usdAtomicFloor(amount))

function figures({ main, savings }: UpgradeBalance) {
  return {
    total: usd(main === undefined ? undefined : main + (savings ?? 0n)),
    spendable: usd(main),
    savings: usd(main === undefined ? undefined : savings ?? 0n),
  }
}

const account = cutoverAccount

const PILLS = [
  { icon: "bolt", label: chooseCopy.pills[0]! },
  { icon: "bolt", label: chooseCopy.pills[1]! },
  { icon: "arrow-up", label: chooseCopy.pills[2]! },
]

/** The run's three steps; a waiting step says why. */
function runSteps(states: StepState[], waitReason?: string): Step[] {
  return upgradingCopy.steps.map((title, i) => {
    const state = states[i]!
    return {
      title,
      state: state === "todo" ? "pending" : state === "failed" ? "active" : state,
      failed: state === "failed",
      status:
        state === "done"
          ? upgradingCopy.done
          : state === "failed"
          ? upgradingCopy.didNotComplete
          : state === "active"
          ? waitReason ?? upgradingCopy.inProgress(2)
          : undefined,
    }
  })
}

/** 1 · Choose (Figma 350:23847 / 409:33893). */
export function UpgradeChoose(props: {
  balance: UpgradeBalance
  /** The account had open paylinks, which the upgrade refunds. */
  paylinks: boolean
  onUpgrade: () => void
  /** Absent while a stopped run holds the funds. */
  onWithdraw?: () => void
  /** The network has no proven checkpoint yet, so the upgrade waits until about `until`. */
  waiting?: { until: string }
  overlay?: ReactNode
}) {
  const shown = figures(props.balance)
  const { waiting } = props
  return (
    <>
      <CutoverPage
        account={account()}
        testId="cutover-choose"
        footer={
          <div className="ww-cutover__actions">
            <PrimaryGradientButton
              title={chooseCopy.upgrade}
              isDisabled={!!waiting}
              testId="cutover-upgrade"
              onClick={props.onUpgrade}
            />
            {props.onWithdraw && (
              <TextButton testId="cutover-withdraw" onClick={props.onWithdraw}>
                {chooseCopy.withdraw}
              </TextButton>
            )}
          </div>
        }
      >
        <Title>{waiting ? chooseCopy.waitingTitle(waiting.until) : chooseCopy.title}</Title>
        <BalanceCard
          label={chooseCopy.balance}
          {...shown}
          note={waiting ? chooseCopy.waitingNote : props.paylinks ? chooseCopy.note : undefined}
          stamp={waiting ? chooseCopy.waitingStamp : chooseCopy.stamp}
        />
        <Pills items={PILLS} />
      </CutoverPage>
      {props.overlay}
    </>
  )
}

/** 2 · Sign: the sheet over 1 or S1. */
export function UpgradeSign(props: {
  balance: UpgradeBalance
  /** Passkey approvals the upgrade asks for, and how many a stopped run saved. */
  approvals: { approved: number; total: number }
  /** The figures are not read yet, or another flow runs. */
  disabled: boolean
  onSign: () => void
  onClose: () => void
}) {
  return (
    <MoveFundsSheet
      figures={figures(props.balance)}
      approvals={props.approvals.total - props.approvals.approved}
      disabled={props.disabled}
      onConfirm={props.onSign}
      onClose={props.onClose}
    />
  )
}

/** 3 Upgrading while the run proves on this device, with the working beat over it. */
export function UpgradePreparing(props: {
  balance: UpgradeBalance
  phase?: MetadataMigrationPhase
  /** Approvals given so far, of how many. */
  approvals?: { approved: number; total: number }
  /** The run waits for this approval's tap. */
  ask?: { number: number; total: number } | null
  /** The browser's passkey prompt is open. */
  signing?: boolean
  /** Why the run waits, in the user's terms. */
  waitReason?: string
  /** Leave upgrade?: the user pressed Back or Cancel. */
  leaving?: boolean
  /** Every proof is done; the sends still need this tab. */
  sending?: boolean
  onSign: () => void
  onCancel: () => void
  onStay: () => void
  onLeave: () => void
}) {
  const { percent, caption } = upgradeProgress(props.phase, props.approvals)
  return (
    <ProgressScreen
      account={account()}
      testId="cutover-upgrading"
      percent={percent}
      caption={caption}
      title={upgradingCopy.title}
      body={upgradingCopy.body}
      banner={{ tone: "warn", ...upgradingCopy.keepOpen }}
      header={{ label: upgradingCopy.moving, value: figures(props.balance).total }}
      steps={runSteps(["active", "todo", "todo"], props.waitReason)}
      footer={upgradingCopy.footer}
      overlay={
        props.leaving ? (
          <LeaveSheet sending={props.sending} onStay={props.onStay} onStop={props.onLeave} />
        ) : (
          !props.sending && (
            <WorkingSheet
              ask={props.ask}
              signing={props.signing}
              onSign={props.onSign}
              onCancel={props.onCancel}
            />
          )
        )
      }
    />
  )
}

/** 4 Upgrading once proving is done: Home's banner opens it over the run. */
export function UpgradeMoving(props: {
  balance: UpgradeBalance
  phase?: MetadataMigrationPhase
  steps: [StepState, StepState, StepState]
  /** Why the run waits, in the user's terms. */
  waitReason?: string
  /** This tab still sends the batches. */
  sending?: boolean
  /** Back to Home; the run goes on. */
  onClose: () => void
}) {
  const { percent, caption } = upgradeProgress(props.phase)
  const elapsed = useElapsed(true)
  const longer = elapsed !== undefined && elapsed > SLOW_AFTER_MS
  return (
    <ProgressScreen
      account={account()}
      testId="cutover-upgrading"
      percent={percent}
      caption={longer ? upgradingCopy.longerRing : caption}
      title={upgradingCopy.title}
      body={props.waitReason ?? (longer ? upgradingCopy.longerBody : upgradingCopy.body)}
      banner={
        props.sending
          ? { tone: "warn", ...upgradingCopy.sending }
          : longer
          ? { tone: "warn", ...upgradingCopy.longer }
          : { tone: "ok", ...upgradingCopy.safe }
      }
      header={{ label: upgradingCopy.moving, value: figures(props.balance).total }}
      steps={runSteps(props.steps, props.waitReason)}
      action={{
        label: upgradingCopy.toWallet,
        onClick: props.onClose,
        testId: "cutover-upgrading-close",
      }}
      onBack={props.onClose}
      footer={props.sending ? upgradingCopy.footer : upgradingCopy.homeFooter}
      notify={!props.sending}
    />
  )
}

/** 5 Done (Figma 389:31770 / 409:35096). */
export function UpgradeDone(props: { balance: UpgradeBalance; onClose: () => void }) {
  const shown = figures(props.balance)
  return (
    <CutoverPage account={account()} testId="cutover-upgrade-done" center>
      <span className="ww-cutover__hero" aria-hidden>
        <img src={doneBadge} alt="" />
      </span>
      <div className="ww-cutover__intro">
        <Title>{upgradeDoneCopy.title}</Title>
        <Lead>{upgradeDoneCopy.body(shown.total)}</Lead>
      </div>
      <DetailsCard
        rows={[
          { label: "Spendable", value: shown.spendable },
          { label: "Savings", value: shown.savings },
        ]}
      />
      <div className="ww-cutover__intro">
        <Eyebrow>{upgradeDoneCopy.unlocked}</Eyebrow>
        <Pills items={[...PILLS, { icon: "megaphone", label: upgradeDoneCopy.newFeatures }]} />
      </div>
      <PrimaryGradientButton
        title={upgradeDoneCopy.button}
        trailingIcon="arrow-right"
        testId="cutover-go-to-wallet"
        onClick={props.onClose}
      />
    </CutoverPage>
  )
}

/**
 * S1: the user left while the run proved, so nothing moved (Figma 401:1947 / 409:38283). Without
 * the Figma's "Withdraw funds instead": the stopped run holds its source, so withdrawal cannot open.
 */
export function UpgradeLeft(props: {
  balance: UpgradeBalance
  onStart: () => void
  overlay?: ReactNode
}) {
  return (
    <>
      <CutoverPage account={account()} testId="cutover-stopped" center>
        <div className="ww-cutover__intro">
          <Badge icon="refresh" />
          <Title>{stoppedCopy.title}</Title>
          <Lead>{stoppedCopy.body}</Lead>
        </div>
        <BalanceCard label={stoppedCopy.balance} {...figures(props.balance)} />
        <div className="ww-cutover__card ww-cutover__facts">
          {stoppedCopy.facts.map((fact) => (
            <Fact key={fact}>{fact}</Fact>
          ))}
        </div>
        <PrimaryGradientButton
          title={stoppedCopy.again}
          testId="cutover-start-again"
          onClick={props.onStart}
        />
      </CutoverPage>
      {props.overlay}
    </>
  )
}

/** S2: the run started moving funds, and a later step stopped (Figma 401:2054 / 425:2030). */
export function UpgradeFinish(props: { balance: UpgradeBalance; onResume: () => void }) {
  const steps = runSteps(["done", "failed", "todo"])
  steps[0]!.status = finishCopy.started
  return (
    <ProgressScreen
      account={account()}
      testId="cutover-finish"
      title={finishCopy.title}
      body={finishCopy.body}
      banner={{ tone: "warn", ...finishCopy.banner }}
      header={{ label: upgradingCopy.moving, value: figures(props.balance).total }}
      steps={steps}
      action={{ label: finishCopy.resume, onClick: props.onResume, testId: "cutover-resume" }}
    />
  )
}
