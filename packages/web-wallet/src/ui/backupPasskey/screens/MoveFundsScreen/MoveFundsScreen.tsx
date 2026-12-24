import { useState, type Ref } from "react"
import {
  savingsTotal,
  untippedFunding,
  type BackupFundingQuote,
  type BalanceView,
  type SavingsLine,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { FactBox, SheetShell, type SheetAction } from "@obsidion/web-ds"
import { fmt } from "../../../../lib/fmt"
import { useSession } from "../../../../session/session"
import { HIDDEN_BALANCE, usdAtomicFloor, usdFromCents } from "../../../parts/format"
import { BALANCE_TIP_BLOCKED_COPY } from "../../../withdraw/speedChoice"
import {
  useSpeedChoice,
  useSpeedOutcome,
  type SpeedChoice,
  type SpeedOutcome,
} from "@obsidion/wallet-features/flows/withdraw/useSpeedChoice"
import { SpeedCheckingPill, SpeedChoicePill } from "../../../withdraw/WithdrawalSpeedPicker"
import { feeSplit } from "@obsidion/wallet-features/backupPasskey/backupCost"
import { payFigures, pricedTip } from "@obsidion/wallet-features/flows/backupPasskey/addSheets"
import { reportPaySubmitted } from "@obsidion/wallet-features/flows/backupPasskey/backupFunnel"
import { useFasterAddCharge } from "@obsidion/wallet-features/flows/backupPasskey/useFasterAddCharge"
import { selectMoving, type MovingPart } from "@obsidion/wallet-features/backupPasskey/moving"
import { costCopy, holdCopy } from "@obsidion/wallet-features/backupPasskey/backupPasskeyCopy"
import type {
  BackupPayFacts,
  BackupScreenProps,
} from "@obsidion/wallet-features/flows/backupPasskey/backupScreen"
import { AddTracker, retryAction } from "../AddTracker/AddTracker"
import { minutes } from "@obsidion/wallet-features/flows/backupPasskey/addTracker"
import copy from "@obsidion/wallet-features/backupPasskey/screens/MoveFundsScreen/MoveFundsScreen.copy"

/** Main Account's balance once the session knows it. */
const mainBalance = ({ known, main }: BalanceView) => (known ? main?.atomic ?? 0n : undefined)
const lineCount = (savings: SavingsLine) => savings.lines.length
const savingsValue = (savings: SavingsLine) => savingsTotal(savings)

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

type MoveFundsProps = BackupScreenProps<"approve"> & {
  cancel?: SheetAction
  ref: Ref<HTMLDivElement>
}

/**
 * B8 until the payment's figures are read, while the driver publishes the deposit address; then the
 * priced sheet.
 */
export function MoveFundsScreen({ pay, ...props }: MoveFundsProps & { pay?: BackupPayFacts }) {
  if (pay) return <PricedMoveFunds {...props} pay={pay} />
  const { screen, actions, cancel, ref } = props
  return (
    <SheetShell
      ref={ref}
      hero={screen.failure ? "warning" : "key"}
      title={copy.title}
      lead={copy.leadUntimed}
      primary={
        screen.failure
          ? retryAction(screen, actions)
          : {
              label: copy.payUnpriced,
              onClick: actions.fund,
              disabled: true,
              testId: "backup-fund-continue",
            }
      }
      secondary={cancel}
      footnote={copy.note}
    >
      <AddTracker screen={screen} />
    </SheetShell>
  )
}

/**
 * B8: step 2 pays the network fee, and the same approval authorizes moving the funds to the new
 * account once the backup is confirmed. The funds are what Main Account keeps after paying, Savings,
 * and the open payment links the move takes back. Its Standard/Faster choice opens on Faster: the
 * tip is small next to the wait it saves, and the funding has to settle before the key is
 * installed. The tip rides inside the funding, so Faster is refused when the one-key account cannot
 * fund both in one transfer; a fit read that fails lets the tip through unchecked. While the
 * funding goes out the figures keep the choice it was priced with, so what they show is what the
 * burn carries.
 */
function PricedMoveFunds({
  screen,
  actions,
  pay,
  cancel,
  ref,
}: MoveFundsProps & { pay: BackupPayFacts }) {
  const busy = screen.busy || screen.sending === true
  const session = useSession()
  const balance = useStore(session.balances.view, mainBalance)
  const hidden = useStore(session.device, (s) => s.hideBalances)
  const savingsLines = useStore(session.savingsLine, lineCount)
  const savings = useStore(session.savingsLine, savingsValue)
  const base = untippedFunding(pay.plan)
  const live = useSpeedChoice(session, {
    active: !busy,
    charge: useFasterAddCharge(session.page, !busy),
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
  const proverTip = pricedTip({
    sending: screen.sending === true,
    chose: sent !== undefined,
    plan: pay.plan,
    chosen: outcome.proverTip,
  })
  const waiting = choice.loading || (proverTip > 0n && !pay.fit?.done)
  const { funding, quote, cost } = payFigures(pay.plan, proverTip)
  const amount = usdFromCents(cost.total)
  const usd = (atomic: bigint | undefined) =>
    atomic === undefined ? undefined : hidden ? HIDDEN_BALANCE : usdAtomicFloor(atomic)
  const moving = selectMoving(
    balance,
    { lines: savingsLines, total: savings },
    funding,
    pay.refunds,
  )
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
  const part = (p: MovingPart) =>
    p.kind === "links"
      ? {
          label: p.count === 1 ? copy.link : fmt(copy.links, { count: p.count }),
          value: copy.linksValue,
        }
      : { label: copy[p.kind], value: usd(p.atomic) ?? "" }
  return (
    <SheetShell
      ref={ref}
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
          reportPaySubmitted(session.page.platform.telemetry, {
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
          {
            label: copy.moving,
            value: usd(moving.total) ?? "",
            breakdown: moving.parts.map(part),
          },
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
