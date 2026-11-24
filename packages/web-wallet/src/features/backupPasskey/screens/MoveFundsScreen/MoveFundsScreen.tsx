import { useState, type Ref } from "react"
import {
  backupFundingQuote,
  savingsTotal,
  untippedFunding,
  type BackupFundingQuote,
  type BalanceView,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { FactBox, SheetShell, type SheetAction } from "@obsidion/web-ds"
import { fmt } from "../../../../lib/fmt"
import { useSession } from "../../../../session/session"
import { HIDDEN_BALANCE, usdAtomicFloor, usdFromCents } from "../../../../ui/format"
import {
  BALANCE_TIP_BLOCKED_COPY,
  useSpeedChoice,
  useSpeedOutcome,
  type SpeedChoice,
  type SpeedOutcome,
} from "../../../withdraw/speedChoice"
import { SpeedCheckingPill, SpeedChoicePill } from "../../../withdraw/WithdrawalSpeedPicker"
import { addCost, feeSplit } from "@obsidion/wallet-features/backupPasskey/backupCost"
import { reportPaySubmitted } from "../../backupFunnel"
import { costCopy, holdCopy } from "@obsidion/wallet-features/backupPasskey/backupPasskeyCopy"
import type {
  BackupPayFacts,
  BackupScreenProps,
} from "@obsidion/wallet-features/engine/backupPasskey/backupScreen"
import { minutes } from "../AddTracker/AddTracker"
import { stepCounter } from "../AddTracker/trackerSteps"
import copy from "@obsidion/wallet-features/backupPasskey/screens/MoveFundsScreen/MoveFundsScreen.copy"

/** Main Account's balance once the session knows it. */
const mainBalance = ({ known, main }: BalanceView) => (known ? main?.atomic ?? 0n : undefined)

/** The charges the fee, in cents, is made of, as the funding's Activity sheet names them. */
function feeRows({ fees }: BackupFundingQuote, fee: bigint) {
  if (typeof fees === "bigint") return [{ label: costCopy.fees, value: usdFromCents(fee) }]
  // The tip rides in the withdrawal.
  const [withdrawal, accountChange] = feeSplit(fee, fees.accountChange)
  return [
    { label: costCopy.withdrawalFee, value: usdFromCents(withdrawal) },
    { label: costCopy.accountChangeFee, value: usdFromCents(accountChange) },
  ]
}

/** How long the first quote may take before the step goes on without it. */
const QUOTE_ANSWER_WITHIN_MS = 15_000

/**
 * B8: step 3 pays the network fee, and the same approval authorizes moving the funds to the new
 * account once the backup is confirmed. The funds are what Main Account keeps after paying, Savings,
 * and the open payment links the move takes back. Its Standard/Faster choice opens on Faster: the
 * tip is small next to the wait it saves, and the funding has to settle before the key is
 * installed. The tip rides inside the funding, so Faster is refused when the one-key account cannot
 * fund both in one transfer; a fit read that fails lets the tip through unchecked. While the
 * funding goes out the figures keep the choice it was priced with, so what they show is what the
 * burn carries.
 */
export function MoveFundsSheet({
  screen,
  actions,
  pay,
  cancel,
  ref,
}: BackupScreenProps<"approve"> & {
  pay: BackupPayFacts
  cancel?: SheetAction
  ref: Ref<HTMLDivElement>
}) {
  const busy = screen.busy || screen.sending === true
  const session = useSession()
  const balance = useStore(session.balances.view, mainBalance)
  const hidden = useStore(session.device, (s) => s.hideBalances)
  const savings = useStore(session.savingsLine)
  const base = untippedFunding(pay.plan)
  const live = useSpeedChoice({
    active: !busy,
    amount: base,
    initialSpeed: "faster",
    answerWithinMs: QUOTE_ANSWER_WITHIN_MS,
  })
  const covers = live.offer && pay.fit?.fits ? pay.fit.fits(base + live.offer.proverTip) : undefined
  const liveOutcome = useSpeedOutcome(live, covers, BALANCE_TIP_BLOCKED_COPY)
  // The choice the send was priced with, shown until the funding is out or the send failed.
  const [sent, setSent] = useState<{ choice: SpeedChoice; outcome: SpeedOutcome }>()
  const { choice, outcome } = busy && sent ? sent : { choice: live, outcome: liveOutcome }
  const { offer } = choice
  // A sheet opened while a send is out has no choice of its own: the plan holds that send's tip.
  const proverTip = screen.sending && !sent ? BigInt(pay.plan.proverTip ?? 0) : outcome.proverTip
  const waiting = choice.loading || (proverTip > 0n && !pay.fit?.done)
  // The tip rides in the withdrawal. A plan saved by a send that never went out carries that send's
  // tip, so the price starts from the untipped funding.
  const funding = base + proverTip
  const quote = backupFundingQuote({ ...pay.plan, fundingAmount: funding.toString() })
  const cost = addCost(quote)
  const amount = usdFromCents(cost.total)
  const usd = (atomic: bigint | undefined) =>
    atomic === undefined ? undefined : hidden ? HIDDEN_BALANCE : usdAtomicFloor(atomic)
  const main = balance === undefined ? undefined : balance > funding ? balance - funding : 0n
  // An account with no Savings line has nothing there to move.
  const saved = savings.lines.length === 0 ? 0n : savingsTotal(savings)
  const moving = main === undefined || saved === undefined ? undefined : main + saved
  // The whole wait, from paying to the backup installed, at the speed the tip buys.
  const etaSeconds = pay.eta && (proverTip > 0n ? pay.eta.tipped : pay.eta.standard)
  const speed = offer ? (
    <SpeedChoicePill
      value={choice.speed}
      onChange={choice.setSpeed}
      faster={offer}
      settled={choice.settled}
      fasterBlocked={outcome.blocked}
      disabled={busy}
      label={copy.speed}
    />
  ) : choice.loading ? (
    <SpeedCheckingPill />
  ) : undefined
  const parts = [
    { label: copy.main, value: usd(main) ?? "" },
    ...(saved !== undefined && saved > 0n ? [{ label: copy.savings, value: usd(saved)! }] : []),
    ...(pay.refunds > 0
      ? [
          {
            label: pay.refunds === 1 ? copy.link : fmt(copy.links, { count: pay.refunds }),
            value: copy.linksValue,
          },
        ]
      : []),
  ]
  return (
    <SheetShell
      ref={ref}
      eyebrow={stepCounter(screen.progress)}
      hero={screen.failure ? "warning" : "key"}
      title={copy.title}
      lead={
        etaSeconds === undefined
          ? copy.leadUntimed
          : fmt(copy.lead, { minutes: minutes(etaSeconds * 1000) })
      }
      primary={{
        label: fmt(copy.pay, { amount }),
        onClick: () => {
          setSent({ choice, outcome })
          reportPaySubmitted({
            speed: choice.speed,
            faster: !offer ? "none" : outcome.blocked ? "blocked" : "offered",
            fee: cost.fee,
            approvals: pay.approvals,
          })
          actions.fund(proverTip)
        },
        loading: busy,
        disabled: waiting,
        testId: "backup-fund-continue",
      }}
      secondary={cancel}
      footnote={copy.note}
    >
      <FactBox
        facts={[
          { label: copy.moving, value: usd(moving) ?? "", breakdown: parts },
          {
            label: copy.fee,
            value: usdFromCents(cost.fee),
            hint: { label: copy.breakdown, title: copy.breakdown, rows: feeRows(quote, cost.fee) },
          },
          ...(cost.hold > 0n
            ? [
                {
                  label: holdCopy.label,
                  value: fmt(holdCopy.value, { amount: usdFromCents(cost.hold) }),
                },
                { label: copy.total, value: amount },
              ]
            : []),
          ...(speed ? [{ label: copy.speed, value: speed }] : []),
        ]}
      />
    </SheetShell>
  )
}
