import { useEffect, useState, type ReactNode } from "react"
import { GradientSpinner, PrimaryGradientButton } from "@obsidion/web-ds"
import doneBadge from "../../assets/cutover/done-badge.png"
import { usdAtomicFloor } from "../parts/format"
import { useWakeLock } from "../parts/hooks"
import {
  chooseCopy,
  finishCopy,
  stoppedCopy,
  upgradeDoneCopy,
  upgradingCopy,
} from "@obsidion/wallet-features/cutover/cutoverCopy"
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
import { cutoverAccount } from "@obsidion/wallet-features/flows/cutover/cutoverAccount"
import { useElapsed } from "@obsidion/wallet-features/flows/cutover/useElapsed"
import { SLOW_AFTER_MS } from "@obsidion/wallet-features/cutover/cutoverView"
import { useSession } from "../../session/session"
import { ProgressScreen } from "../cutover/ProgressScreen"
import { LeaveSheet, MoveFundsSheet, WorkingSheet } from "../cutover/sheets"
import type { UpgradeRing } from "@obsidion/wallet-features/cutover/upgradeProgress"

export type StepState = "done" | "active" | "todo" | "failed"

export interface UpgradeBalance {
  main?: bigint
  savings?: bigint
}

const usd = (amount: bigint | undefined) =>
  amount === undefined ? undefined : usdAtomicFloor(amount)

function amounts({ main, savings }: UpgradeBalance) {
  return {
    total: usd(main === undefined ? undefined : main + (savings ?? 0n)),
    spendable: usd(main),
    savings: usd(main === undefined ? undefined : savings ?? 0n),
  }
}

function figures(balance: UpgradeBalance) {
  const { total = "--", spendable = "--", savings = "--" } = amounts(balance)
  return { total, spendable, savings }
}

function moving({ balance, updateOnly }: { balance: UpgradeBalance; updateOnly?: boolean }) {
  return updateOnly ? undefined : { label: upgradingCopy.moving, value: figures(balance).total }
}

const CHECK_SLOW_AFTER_MS = 30_000

const PILLS = [
  { icon: "bolt", label: chooseCopy.pills[0]! },
  { icon: "bolt", label: chooseCopy.pills[1]! },
  { icon: "arrow-up", label: chooseCopy.pills[2]! },
]

function runSteps(states: StepState[], waitReason?: string, updateOnly = false): Step[] {
  if (updateOnly) {
    const state = states.every((s) => s === "done")
      ? "done"
      : states.includes("failed")
      ? "failed"
      : "active"
    return stepsFor([state], upgradingCopy.steps.slice(0, 1), waitReason)
  }
  return stepsFor(states, upgradingCopy.steps, waitReason)
}

function stepsFor(states: StepState[], titles: readonly string[], waitReason?: string): Step[] {
  return titles.map((title, i) => {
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

export function UpgradeChoose(props: {
  balance: UpgradeBalance
  paylinks: boolean
  onUpgrade: () => void
  onWithdraw?: () => void
  waiting?: boolean
  checking?: boolean
  onShown?: () => void
  overlay?: ReactNode
  transactions: (onClose: () => void) => ReactNode
}) {
  const session = useSession()
  useWakeLock(true)
  const { checking, onShown } = props
  // eslint-disable-next-line local/effect-hook -- ZKM-1625
  useEffect(() => {
    if (!checking) onShown?.()
  }, [checking, onShown])
  const shown = amounts(props.balance)
  const { waiting } = props
  const [transactionsOpen, setTransactionsOpen] = useState(false)
  const checkingFor = useElapsed(session, !!props.checking)
  const slow = checkingFor !== undefined && checkingFor >= CHECK_SLOW_AFTER_MS
  return (
    <>
      <CutoverPage
        account={cutoverAccount(session)}
        testId="cutover-choose"
        footer={
          <div className="ww-cutover__actions">
            {props.checking && (
              <span className="ww-cutover__caption ww-cutover__checking" role="status">
                <GradientSpinner size={14} />
                <span>
                  {shown.total === undefined ? chooseCopy.reading : chooseCopy.preparing}
                  {slow && `. ${chooseCopy.slow}`}
                </span>
              </span>
            )}
            <PrimaryGradientButton
              title={chooseCopy.upgrade}
              isDisabled={!!waiting || !!props.checking}
              testId="cutover-upgrade"
              onClick={props.onUpgrade}
            />
            {props.onWithdraw && (
              <TextButton
                testId="cutover-withdraw"
                disabled={props.checking}
                onClick={props.onWithdraw}
              >
                {chooseCopy.withdraw}
              </TextButton>
            )}
          </div>
        }
      >
        <Title>{waiting ? chooseCopy.waitingTitle : chooseCopy.title}</Title>
        <BalanceCard
          label={chooseCopy.balance}
          {...shown}
          note={waiting ? chooseCopy.waitingNote : props.paylinks ? chooseCopy.note : undefined}
          noteAction={
            !waiting && props.paylinks
              ? {
                  label: chooseCopy.seeTransactions,
                  testId: "cutover-see-transactions",
                  onClick: () => setTransactionsOpen(true),
                }
              : undefined
          }
          stamp={waiting ? chooseCopy.waitingStamp : chooseCopy.stamp}
        />
        <Pills items={PILLS} />
      </CutoverPage>
      {transactionsOpen && props.transactions(() => setTransactionsOpen(false))}
      {props.overlay}
    </>
  )
}

export function UpgradeSign(props: {
  balance: UpgradeBalance
  approvals?: number
  disabled: boolean
  updateOnly?: boolean
  onSign: () => void
  onClose: () => void
}) {
  useWakeLock(true)
  return (
    <MoveFundsSheet
      figures={props.updateOnly ? undefined : figures(props.balance)}
      approvals={props.approvals}
      disabled={props.disabled}
      onConfirm={props.onSign}
      onClose={props.onClose}
    />
  )
}

export function UpgradePreparing(props: {
  balance: UpgradeBalance
  ring: UpgradeRing
  steps: [StepState, StepState, StepState]
  ask?: { number: number; total: number } | null
  signing?: boolean
  waitReason?: string
  leaving?: boolean
  sending?: boolean
  updateOnly?: boolean
  onSign: () => void
  onCancel: () => void
  onStay: () => void
  onLeave: () => void
}) {
  const session = useSession()
  useWakeLock(true)
  const { percent } = props.ring
  return (
    <ProgressScreen
      account={cutoverAccount(session)}
      testId="cutover-upgrading"
      percent={percent}
      tip={upgradingCopy.tip}
      spin
      title={upgradingCopy.title}
      body={props.updateOnly ? upgradingCopy.updateBody : upgradingCopy.body}
      banner={{ tone: "warn", ...upgradingCopy.keepOpen }}
      header={moving(props)}
      steps={runSteps(props.steps, props.waitReason, props.updateOnly)}
      overlay={
        props.leaving ? (
          <LeaveSheet onStay={props.onStay} onStop={props.onLeave} />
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

export function UpgradeMoving(props: {
  balance: UpgradeBalance
  ring: UpgradeRing
  steps: [StepState, StepState, StepState]
  waitReason?: string
  updateOnly?: boolean
}) {
  const session = useSession()
  useWakeLock(true)
  const { percent } = props.ring
  const elapsed = useElapsed(session, true)
  const longer = elapsed !== undefined && elapsed > SLOW_AFTER_MS
  return (
    <ProgressScreen
      account={cutoverAccount(session)}
      testId="cutover-upgrading"
      percent={percent}
      caption={longer ? upgradingCopy.longerRing : undefined}
      tip={upgradingCopy.tip}
      spin
      title={upgradingCopy.title}
      body={props.waitReason ?? (props.updateOnly ? upgradingCopy.updateBody : upgradingCopy.body)}
      banner={longer ? { tone: "warn", ...upgradingCopy.longer } : undefined}
      header={moving(props)}
      steps={runSteps(props.steps, props.waitReason, props.updateOnly)}
      notify
    />
  )
}

export function UpgradeDone(props: {
  balance: UpgradeBalance
  updateOnly?: boolean
  onClose: () => void
}) {
  const session = useSession()
  useWakeLock(true)
  const shown = figures(props.balance)
  return (
    <CutoverPage account={cutoverAccount(session)} testId="cutover-upgrade-done" center>
      <span className="ww-cutover__hero" aria-hidden>
        <img src={doneBadge} alt="" />
      </span>
      <div className="ww-cutover__intro">
        <Title>{upgradeDoneCopy.title}</Title>
        <Lead>
          {props.updateOnly ? upgradeDoneCopy.updated : upgradeDoneCopy.body(shown.total)}
        </Lead>
      </div>
      {!props.updateOnly && (
        <DetailsCard
          rows={[
            { label: "Spendable", value: shown.spendable },
            { label: "Savings", value: shown.savings },
          ]}
        />
      )}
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

export function UpgradeLeft(props: {
  balance: UpgradeBalance
  onStart: () => void
  overlay?: ReactNode
}) {
  const session = useSession()
  useWakeLock(true)
  return (
    <>
      <CutoverPage account={cutoverAccount(session)} testId="cutover-stopped" center>
        <div className="ww-cutover__intro">
          <Badge icon="refresh" />
          <Title>{stoppedCopy.title}</Title>
          <Lead>{stoppedCopy.body}</Lead>
        </div>
        <BalanceCard label={stoppedCopy.balance} {...amounts(props.balance)} />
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

export function UpgradeFinish(props: { balance: UpgradeBalance; onResume: () => void }) {
  const session = useSession()
  useWakeLock(true)
  const steps = runSteps(["done", "done", "failed"])
  steps[1]!.status = finishCopy.started
  return (
    <ProgressScreen
      account={cutoverAccount(session)}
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
