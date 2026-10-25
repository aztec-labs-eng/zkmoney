/** The upgrade's full-screen steps (Figma 13261:899 mobile, 13261:2710 desktop: 1 to 5). */
import type { ReactNode } from "react"
import { usdAtomicFloor } from "../../ui/format"
import { usePhoneLayout } from "../../ui/usePhoneLayout"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { useElapsed } from "../withdraw/ownWalletSteps"
import {
  Banner,
  FooterNote,
  glyphs,
  LeaveSheet,
  PasskeySheet,
  Primary,
  ProgressRing,
  Steps,
  Summary,
  Tertiary,
  WithdrawFrame,
  type StepState,
  type SummaryRow,
} from "../withdraw/withdrawFlow"
import badge from "../../assets/migration/upgrade-done-badge.webp"
import arrowPath from "../../assets/migration/arrow-path-28.svg"
import arrowUp14 from "../../assets/migration/arrow-up-14.svg"
import arrowUp16 from "../../assets/migration/arrow-up-16.svg"
import bolt14 from "../../assets/migration/bolt-14.svg"
import bolt16 from "../../assets/migration/bolt-16.svg"
import infoCircle from "../../assets/migration/info-circle-16.svg"
import questionCircle from "../../assets/migration/question-circle-12.svg"
import checkCircle from "../../assets/withdraw/check-circle-16.svg"
import triangleDanger from "../../assets/withdraw/triangle-danger.svg"
import triangleWarn from "../../assets/withdraw/triangle-warn.svg"
import { keepOpenCopy } from "./upgradeCopy"
import "./upgradeFlow.css"

const step = (n: number) => `UPGRADE · STEP ${n} OF 3`
const FREE: SummaryRow = { label: "Network fee", value: "Free", tone: "free" }
const COUNT = ["", "one", "two", "three", "four", "five", "six"]
const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1)
const times = (n: number) =>
  n === 1 ? "once" : n === 2 ? "twice" : `${COUNT[n] ?? String(n)} times`
const ORDINAL = ["", "first", "second", "third", "fourth", "fifth", "sixth"]

/** Spendable and Savings, in base units; undefined while not read. */
export interface UpgradeBalance {
  main?: bigint
  savings?: bigint
}

const usd = (amount: bigint | undefined) => (amount === undefined ? "…" : usdAtomicFloor(amount))
const total = ({ main, savings }: UpgradeBalance) =>
  main === undefined ? undefined : main + (savings ?? 0n)

function BalanceCard(props: {
  balance: UpgradeBalance
  label?: string
  note?: string
  tone?: "done"
}) {
  const sum = total(props.balance)
  const [whole, cents] = sum === undefined ? ["…"] : usdAtomicFloor(sum).split(".")
  return (
    <div className="ww-up__balance" data-tone={props.tone}>
      <div className="ww-up__total">
        <span>{props.label ?? "Your balance"}</span>
        <b>
          {whole}
          {cents && <small>.{cents}</small>}
        </b>
      </div>
      <div className="ww-up__split">
        <div>
          <span>Spendable</span>
          <b>{usd(props.balance.main)}</b>
        </div>
        <i />
        <div>
          <span>Savings</span>
          <b>{usd(props.balance.main === undefined ? undefined : props.balance.savings ?? 0n)}</b>
        </div>
      </div>
      {props.note && (
        <p className="ww-up__balance-note">
          <img src={infoCircle} alt="" width={16} height={16} />
          {props.note}
        </p>
      )}
    </div>
  )
}

function Pills({ small }: { small?: boolean }) {
  const pills: [string, string][] = [
    [small ? bolt14 : bolt16, "Faster deposits"],
    [small ? bolt14 : bolt16, "Faster withdrawals"],
    [small ? arrowUp14 : arrowUp16, "Higher limits"],
  ]
  const size = small ? 14 : 16
  return (
    <ul className="ww-up__pills" data-small={small || undefined}>
      {pills.map(([icon, label]) => (
        <li key={label}>
          <img src={icon} alt="" width={size} height={size} />
          {label}
        </li>
      ))}
    </ul>
  )
}

/** 1: shown on launch while an upgrade is offered. */
export function UpgradeChoose(props: {
  balance: UpgradeBalance
  /** The account had open paylinks, which the upgrade refunds. */
  paylinks: boolean
  onUpgrade: () => void
  onWithdraw: () => void
}) {
  return (
    <WithdrawFrame
      title="Upgrade to keep using zk.money"
      footer={
        <div className="ww-up__choose-actions">
          <Primary title="Upgrade now" onClick={props.onUpgrade} />
          <Tertiary onClick={props.onWithdraw}>Withdraw funds instead</Tertiary>
          <span className="ww-up__fee-chip">
            <img src={questionCircle} alt="" width={12} height={12} />
            Withdrawing costs a small network fee
          </span>
        </div>
      }
    >
      <div className="ww-up__choose">
        <div className="ww-up__stamped">
          <BalanceCard
            balance={props.balance}
            note={
              props.paylinks ? "Unclaimed paylinks have been refunded to your balance." : undefined
            }
          />
          <span className="ww-up__stamp">About 5 min</span>
        </div>
        <Pills />
      </div>
    </WithdrawFrame>
  )
}

const approvalLead = (number: number, total: number) =>
  total > 1
    ? number === 1
      ? `This approves the first of ${
          COUNT[total] ?? total
        } transactions. Keep zk.money open until your funds are sent.`
      : `This approves the ${
          ORDINAL[number] ?? `#${number}`
        } transaction. Keep zk.money open until your funds are sent.`
    : "This approves the transaction. Keep zk.money open until your funds are sent."

/** 2b and 3c: the step before each browser passkey prompt. */
function ApprovalSheet(props: {
  number: number
  total: number
  onSign: () => void
  onCancel: () => void
}) {
  const handle = loadWalletIdentity()?.handle
  return (
    <PasskeySheet
      eyebrow={`APPROVAL ${props.number} OF ${props.total}`}
      lead={approvalLead(props.number, props.total)}
      rows={[
        {
          label: "Message",
          value:
            props.number === 1
              ? "Move my funds to zk.money v6"
              : "Deposit my funds into zk.money v6",
        },
        ...(handle ? [{ label: "From", value: `${handle}.zk.money` }] : []),
        "divider",
        FREE,
      ]}
      onSign={props.onSign}
      onCancel={props.onCancel}
    />
  )
}

/** 2 and 2b. */
export function UpgradeSign(props: {
  balance: UpgradeBalance
  /** Passkey approvals the upgrade asks for, and how many a stopped run saved. */
  approvals: { approved: number; total: number }
  /** 2b: the sheet before the first prompt. */
  confirming: boolean
  /** The figures are not read yet, or another flow runs. */
  disabled: boolean
  onConfirm: () => void
  onSign: () => void
  onCancelSign: () => void
  onBack: () => void
}) {
  const { balance, approvals } = props
  const left = approvals.total - approvals.approved
  const confirms = times(left)
  const next: [string, string, string][] = [
    ...(left > 0
      ? [
          [
            "Confirm",
            `${capital(confirms)} with your passkey${left > 1 ? ", once per transaction" : ""}`,
            "violet",
          ] as [string, string, string],
        ]
      : []),
    ["Prepare", "About 3 min. Keep zk.money open", "amber"],
    ["Move", "About 2 min. Keep zk.money open", "amber"],
  ]
  return (
    <WithdrawFrame
      onBack={props.onBack}
      hero={glyphs.sign}
      eyebrow={step(1)}
      title="Approve the move"
      lead={
        left > 0
          ? `Approve moving your funds to the new zk.money. You confirm ${confirms} with your passkey, then we do the rest.`
          : "Approve moving your funds to the new zk.money. We do the rest."
      }
      footer={
        <>
          <Primary
            title={left > 0 ? "Confirm with passkey" : "Upgrade now"}
            disabled={props.disabled}
            onClick={left > 0 ? props.onConfirm : props.onSign}
          />
          <Tertiary onClick={props.onBack}>Back</Tertiary>
        </>
      }
      overlay={
        props.confirming && (
          <ApprovalSheet
            number={approvals.approved + 1}
            total={approvals.total}
            onSign={props.onSign}
            onCancel={props.onCancelSign}
          />
        )
      }
    >
      <div className="ww-up__sign">
        <Summary
          rows={[
            { label: "Moving", value: usd(total(balance)), head: true },
            {
              label: "Spendable · Savings",
              value:
                balance.main === undefined
                  ? "…"
                  : `${usd(balance.main)} · ${usd(balance.savings ?? 0n)}`,
            },
            FREE,
          ]}
        />
        <div className="ww-wf__card ww-up__next">
          <span>WHAT HAPPENS NEXT</span>
          <ol>
            {next.map(([label, detail, tone], i) => (
              <li key={label} data-tone={tone}>
                <i>{i + 1}</i>
                <span>
                  <b>{label}</b>
                  <em>{detail}</em>
                </span>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </WithdrawFrame>
  )
}

/** 3 and 3c: proving on this device. */
export function UpgradePreparing(props: {
  /** Approvals given so far, of how many. */
  approvals?: { approved: number; total: number }
  /** 3c: the run waits for this approval's tap. */
  ask?: { number: number; total: number } | null
  /** Why the run waits, in the user's terms. */
  waitReason?: string
  onSign: () => void
  onCancelSign: () => void
  /** 3b: the user pressed Back. */
  leaving?: boolean
  /** Every proof is done, so the run may have sent funds. */
  sending?: boolean
  onStay?: () => void
  onLeave?: () => void
}) {
  const elapsed = useElapsed()
  const { approvals, ask } = props
  const caption = ask
    ? `Waiting for approval ${ask.number} of ${ask.total}`
    : approvals
    ? `Proof ${Math.max(approvals.approved, 1)} of ${approvals.total}`
    : "Elapsed"
  return (
    <WithdrawFrame
      layout="single"
      before={
        <>
          <Banner tone="warn" title="Keep zk.money open" body="Leaving now restarts the upgrade." />
          <ProgressRing value={elapsed} caption={caption} />
        </>
      }
      eyebrow={step(2)}
      title="Preparing your upgrade"
      lead={
        ask
          ? "One more approval, then we build the second proof."
          : props.waitReason ?? "We are building your proof on this device. Nothing has moved yet."
      }
      footer={<FooterNote>Keep zk.money open until your funds are sent.</FooterNote>}
      overlay={
        // Back asks first. "Stay and finish" shows the pending approval again.
        props.leaving ? (
          <LeaveSheet
            body={
              props.sending
                ? "Your upgrade will pause. Your funds are safe. Open zk.money again to finish it."
                : "Your upgrade will start over. Nothing has moved and your balance is safe. Starting again takes about 5 minutes."
            }
            onStay={props.onStay!}
            onLeave={props.onLeave!}
          />
        ) : (
          ask && (
            <ApprovalSheet
              number={ask.number}
              total={ask.total}
              onSign={props.onSign}
              onCancel={props.onCancelSign}
            />
          )
        )
      }
    />
  )
}

/** 4: what the user approved is sent, then the relayers move it. */
export function UpgradeMoving(props: {
  moving?: bigint
  steps: [StepState, StepState, StepState]
  /** Why the run waits, in the user's terms. */
  waitReason?: string
  /** This tab still sends the funds, so it must stay open. */
  sending?: boolean
  /** Closing the step leaves the run going. */
  onClose: () => void
}) {
  const phone = usePhoneLayout()
  const [withdraw, deposit, account] = props.steps
  const detail = (state: StepState, active: string) =>
    state === "done" ? "Done" : state === "active" ? active : undefined
  return (
    <WithdrawFrame
      layout="single"
      before={
        props.sending ? (
          <Banner
            tone="warn"
            title={keepOpenCopy.title}
            body={phone ? keepOpenCopy.phone : keepOpenCopy.desktop}
          />
        ) : (
          <Banner
            tone="ok"
            title="Safe to close the app"
            body="We will finish in the background. Come back any time."
          />
        )
      }
      eyebrow={step(3)}
      title="Moving your funds"
      lead={
        props.sending
          ? "Your approvals are in. zk.money is sending your funds from this device."
          : "Your signature is in. Relayers are sending two transactions for you."
      }
      footer={
        <>
          <Tertiary onClick={props.onClose}>Close</Tertiary>
          {!props.sending && (
            <FooterNote>Reopening the app shows this screen until it is done.</FooterNote>
          )}
        </>
      }
    >
      <Steps
        head={["Moving", usd(props.moving)]}
        steps={[
          {
            state: withdraw,
            label: "Withdraw from old wallet",
            detail: detail(withdraw, props.waitReason ?? "In progress"),
          },
          {
            state: deposit,
            label: "Deposit to new wallet",
            detail: detail(deposit, props.waitReason ?? "In progress · about 2 min"),
          },
          { state: account, label: "Update your account", detail: detail(account, "In progress") },
        ]}
      />
    </WithdrawFrame>
  )
}

type Confetti = [number, number, number, number, number, number, string]
/** Around the badge: center offset, size, Figma rotation (radians), opacity, color. */
const PHONE_CONFETTI: Confetti[] = [
  [104, 38, 4, 8, 0, 0.55, "#9c04ff"],
  [140, 69, 6, 13, -0.82, 0.68, "#0693ff"],
  [96, 74, 8, 11, -1.641, 0.81, "#56e79d"],
  [50, 76, 5, 9, -2.461, 0.94, "#ffc85c"],
  [27, 123, 7, 14, -0.14, 0.67, "#ff7ad9"],
  [-19, 108, 4, 12, -0.96, 0.8, "#b99cff"],
  [-55, 84, 6, 10, -1.78, 0.93, "#9c04ff"],
  [-81, 63, 8, 8, -2.601, 0.66, "#0693ff"],
  [-143, 75, 5, 13, -0.279, 0.79, "#56e79d"],
  [-143, 39, 7, 11, -1.1, 0.92, "#ffc85c"],
  [-132, 12, 4, 9, -1.92, 0.65, "#ff7ad9"],
  [-112, -12, 6, 14, -2.74, 0.78, "#b99cff"],
  [-136, -34, 8, 12, -0.419, 0.91, "#9c04ff"],
  [-92, -52, 5, 10, -1.239, 0.64, "#0693ff"],
  [-51, -59, 7, 8, -2.059, 0.77, "#56e79d"],
  [-15, -56, 4, 13, -2.88, 0.9, "#ffc85c"],
  [31, -76, 6, 11, -0.559, 0.63, "#ff7ad9"],
  [69, -65, 8, 9, -1.379, 0.76, "#b99cff"],
  [91, -46, 5, 14, -2.199, 0.89, "#9c04ff"],
  [92, -24, 7, 12, -3.019, 0.62, "#0693ff"],
  [163, -6, 4, 10, -0.698, 0.75, "#56e79d"],
  [150, 14, 6, 8, -1.518, 0.88, "#ffc85c"],
]
/** The desktop panel covers the rest. */
const DESKTOP_CONFETTI: Confetti[] = [
  [41, -120, 6, 11, -0.559, 0.63, "#ff7ad9"],
  [-187, -63, 8, 12, -0.419, 0.91, "#9c04ff"],
  [-153, -28, 6, 14, -2.74, 0.78, "#b99cff"],
  [-181, 2, 4, 9, -1.92, 0.65, "#ff7ad9"],
  [-197, 39, 7, 11, -1.1, 0.92, "#ffc85c"],
  [-196, 85, 5, 13, -0.279, 0.79, "#56e79d"],
]

const confetti = (pieces: Confetti[], layout: "phone" | "desktop") =>
  pieces.map(([x, y, w, h, rotation, opacity, color], i) => (
    <i
      key={`${layout}${i}`}
      data-layout={layout}
      style={{
        width: w,
        height: h,
        opacity,
        background: color,
        transform: `translate(${x - w / 2}px, ${y - h / 2}px) rotate(${rotation}rad)`,
      }}
    />
  ))

function Celebration(): ReactNode {
  return (
    <div className="ww-up__celebration" aria-hidden>
      <span className="ww-up__glow" />
      <span className="ww-up__glow" data-tone="blue" />
      <img src={badge} alt="" />
      {confetti(PHONE_CONFETTI, "phone")}
      {confetti(DESKTOP_CONFETTI, "desktop")}
    </div>
  )
}

/** 5. */
export function UpgradeDone(props: { balance: UpgradeBalance; onClose: () => void }) {
  return (
    <WithdrawFrame
      art={<Celebration />}
      title="You're on the new zk.money"
      lead="Everything came with you. Same balance, same tag."
      footer={<Primary title="Go to wallet" onClick={props.onClose} />}
    >
      <div className="ww-up__done">
        <BalanceCard
          balance={props.balance}
          note="Savings may include interest earned."
          tone="done"
        />
        <div className="ww-up__unlocked">
          <span>NOW UNLOCKED</span>
          <Pills small />
        </div>
      </div>
    </WithdrawFrame>
  )
}

const glyph = (src: string) => <img src={src} alt="" width={28} height={28} />

/**
 * S1: the user left while the run proved, so nothing moved. Without the Figma's "Withdraw funds
 * instead": the stopped run holds its source, so withdrawal cannot open.
 */
export function UpgradeLeft(props: { balance: UpgradeBalance; onStart: () => void }) {
  return (
    <WithdrawFrame
      hero={glyph(arrowPath)}
      heroTone="warn"
      title="Your upgrade didn't finish"
      lead="You left before it was ready, so nothing moved. Start again. It takes about 5 minutes."
      footer={<Primary title="Start again" onClick={props.onStart} />}
    >
      <div className="ww-up__done">
        <BalanceCard balance={props.balance} label="Your balance, unchanged" tone="done" />
        <ul className="ww-wf__card ww-up__facts">
          {[
            "Nothing left your wallet",
            "Same balance, same tag",
            "Keep zk.money open until your funds are sent",
          ].map((fact) => (
            <li key={fact}>
              <img src={checkCircle} alt="" width={18} height={18} />
              {fact}
            </li>
          ))}
        </ul>
      </div>
    </WithdrawFrame>
  )
}

/** S2: the run started moving funds, and a later step stopped. */
export function UpgradeFinish(props: {
  moving?: bigint
  onResume: () => void
  onHelp: () => void
}) {
  return (
    <WithdrawFrame
      layout="single"
      hero={glyph(triangleWarn)}
      heroTone="warn"
      title="Finish your upgrade"
      lead="Your funds started moving but the upgrade did not complete. They are safe. Resume to finish."
      footer={
        <>
          <Primary title="Resume" onClick={props.onResume} />
          <Tertiary onClick={props.onHelp}>Get help</Tertiary>
        </>
      }
    >
      <div className="ww-up__stopped">
        <Steps
          head={["Moving", usd(props.moving)]}
          steps={[
            { state: "done", label: "Withdraw from old wallet", detail: "Started" },
            { state: "failed", label: "Deposit to new wallet", detail: "Did not complete" },
            { state: "todo", label: "Update your account" },
          ]}
        />
      </div>
    </WithdrawFrame>
  )
}

/** S3: the run stopped before anything moved, on a cause the user may not clear. */
export function UpgradeError(props: {
  reason: string
  onRetry: () => void
  onSupport: () => void
}) {
  return (
    <WithdrawFrame
      layout="single"
      hero={glyph(triangleDanger)}
      heroTone="danger"
      title="Something went wrong"
      lead="The upgrade did not complete. Nothing moved and your balance is safe."
      footer={
        <>
          <Primary title="Retry" onClick={props.onRetry} />
          <Tertiary onClick={props.onSupport}>Contact support</Tertiary>
        </>
      }
    >
      <div className="ww-up__stopped">
        <Summary rows={[{ label: "What happened", value: props.reason }]} />
      </div>
    </WithdrawFrame>
  )
}
