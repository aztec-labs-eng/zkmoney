import {
  approvedBy,
  completesApprovals,
  potReady,
  type PotRecord,
  type PotSummary,
  type PotUnsettled,
} from "@obsidion/front-core"
import type { PotProposalState, PotState } from "@obsidion/sdk"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { usdAtomic } from "../../../ui/format"
import { useBusyLabel, useUserFlowActive } from "../../operations/operations"
import { PotConfirming } from "../PotConfirming/PotConfirming"
import { reportPotError } from "../potErrors"
import { approveAndPayOut, approvePayment, payOut } from "../potFlows"
import { useDecimals } from "../usePot"
import { usePotName } from "../usePotName"
import shared from "../pots.module.css"
import copy from "./PotProposals.copy"
import styles from "./PotProposals.module.css"

function nameOf(state: PotState, account: string): string | undefined {
  return state.members.find((m) => m.account.toString().toLowerCase() === account.toLowerCase())
    ?.tag
}

function Pending({
  record,
  state,
  proposal,
  me,
  member,
  confirming,
}: {
  record: PotRecord
  state: PotState
  proposal: PotProposalState
  me: string
  /** Only members approve; anyone runs a payment that has its approvals. */
  member: boolean
  /** A transaction of this page makes or approves it: nothing more can go until it lands. */
  confirming: boolean
}) {
  const session = useSession()
  const decimals = useDecimals()
  const flowActive = useUserFlowActive()
  const busyLabel = useBusyLabel()
  const recipient = proposal.recipient.toString()
  const name = usePotName(recipient, me, nameOf(state, recipient))
  const proposer = usePotName(
    proposal.proposer.toString(),
    me,
    nameOf(state, proposal.proposer.toString()),
  )
  const amount = usdAtomic(proposal.amount, decimals)
  const payment = fmt(copy.pay, { name, amount })
  const { threshold } = state.config
  const ready = potReady(proposal, threshold)
  const mine = approvedBy(proposal, me)
  const last = member && completesApprovals(proposal, me, threshold)
  const progress = Math.min(1, proposal.approvers.length / threshold)

  const act = async () => {
    const toMe = recipient.toLowerCase() === me.toLowerCase()
    try {
      if (ready) {
        const summary = fmt(copy.paySummary, { amount, name: record.name })
        await payOut(session, record, proposal, summary, toMe)
      } else if (last) {
        const summary = fmt(copy.approveAndPaySummary, { amount, name: record.name })
        await approveAndPayOut(session, record, proposal, summary, toMe)
      } else {
        await approvePayment(session, record, proposal.hash, fmt(copy.approveSummary, { amount }))
      }
    } catch (e) {
      reportPotError(e, ready ? "pot:pay" : last ? "pot:approve-pay" : "pot:approve")
    }
  }

  return (
    <div className={styles.proposal} data-testid="pot-proposal">
      <div className={shared.row}>
        <span className={shared.rowMain}>
          <span className={shared.rowTitle}>{proposal.label || payment}</span>
          {proposal.label && <span className={shared.rowSub}>{payment}</span>}
          <span className={shared.rowSub}>
            {fmt(copy.approvals, {
              count: proposal.approvers.length,
              threshold,
              proposer,
            })}
          </span>
        </span>
      </div>
      <div className={shared.bar}>
        <div className={shared.barFill} style={{ width: `${progress * 100}%` }} />
      </div>
      {confirming && <PotConfirming />}
      {!confirming && (ready || (member && !mine)) && (
        <PrimaryGradientButton
          title={
            flowActive ? busyLabel : ready ? copy.payOut : last ? copy.approveAndPay : copy.approve
          }
          buttonStyle={ready || last ? "gradient" : "dark"}
          className={styles.action}
          isDisabled={flowActive}
          onClick={() => void act()}
          testId={ready ? "pot-pay" : last ? "pot-approve-pay" : "pot-approve"}
        />
      )}
      {!confirming && !ready && mine && <span className={shared.hint}>{copy.waiting}</span>}
    </div>
  )
}

function Paid({
  state,
  proposal,
  me,
  confirming,
}: {
  state: PotState
  proposal: PotProposalState
  me: string
  /** The transaction that pays it has not landed. */
  confirming: boolean
}) {
  const decimals = useDecimals()
  const recipient = proposal.recipient.toString()
  const name = usePotName(recipient, me, nameOf(state, recipient))
  const paid = fmt(copy.paidRow, { name })
  return (
    <div className={shared.row}>
      <span className={shared.rowMain}>
        <span className={shared.rowTitle}>{proposal.label || paid}</span>
        {proposal.label && <span className={shared.rowSub}>{paid}</span>}
        {confirming && <PotConfirming />}
      </span>
      <span className={shared.rowAmount}>{usdAtomic(proposal.amount, decimals)}</span>
    </div>
  )
}

/** The payments waiting for approval, which a member approves or runs, and those the pot made. */
export function PotProposals({
  record,
  state,
  summary,
  unsettled,
  me,
}: {
  record: PotRecord
  state: PotState
  summary: PotSummary
  unsettled: PotUnsettled
  me: string
}) {
  const confirming = (proposal: PotProposalState) =>
    unsettled.proposals.includes(proposal.hash.toString())
  return (
    <>
      {summary.pending.length > 0 && (
        <section className={shared.card}>
          <span className={shared.eyebrow}>{copy.pending}</span>
          {summary.pending.map((proposal) => (
            <Pending
              key={proposal.hash.toString()}
              record={record}
              state={state}
              proposal={proposal}
              me={me}
              member={summary.me !== undefined}
              confirming={confirming(proposal)}
            />
          ))}
        </section>
      )}
      {summary.paidOut.length > 0 && (
        <section className={shared.card}>
          <span className={shared.eyebrow}>{copy.paid}</span>
          {summary.paidOut.map((proposal) => (
            <Paid
              key={proposal.hash.toString()}
              state={state}
              proposal={proposal}
              me={me}
              confirming={confirming(proposal)}
            />
          ))}
        </section>
      )}
    </>
  )
}
