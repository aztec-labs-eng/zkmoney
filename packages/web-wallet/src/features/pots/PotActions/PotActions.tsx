import { useState } from "react"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { normalizeTag, WalletError, type PotRecord, type PotSummary } from "@obsidion/front-core"
import type { PotState } from "@obsidion/sdk"
import { PrimaryGradientButton, TextField } from "@obsidion/web-ds"
import { showReportableError } from "../../../errors/errorModal"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { usdAtomic } from "../../../ui/format"
import { resolveTagForCommit } from "../../contacts/registryResolution"
import { PotAmountForm } from "../PotAmountForm/PotAmountForm"
import { PotJoinCard } from "../PotJoinCard/PotJoinCard"
import { addToPot, joinPot, proposePayment } from "../potFlows"
import { useDecimals } from "../usePot"
import { usePotName } from "../usePotName"
import shared from "../pots.module.css"
import copy from "./PotActions.copy"
import styles from "./PotActions.module.css"

type Mode = "add" | "propose"

function MemberChoice({
  account,
  tag,
  me,
  on,
  pick,
}: {
  account: string
  tag?: string
  me: string
  on: boolean
  pick: () => void
}) {
  const name = usePotName(account, me, tag)
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      className={`zkm-btn-reset ${shared.segment}`}
      data-on={on || undefined}
      onClick={pick}
    >
      {name}
    </button>
  )
}

/** The account a typed tag names, refusing one the Registry does not hold. */
async function recipientOf(session: ReturnType<typeof useSession>, typed: string) {
  const tag = normalizeTag(typed)
  const found = tag ? await resolveTagForCommit(session.page, tag) : undefined
  if (found?.status !== "resolved") {
    throw new WalletError("contact.unregistered", typed, { data: { tag: typed } })
  }
  return AztecAddress.fromStringUnsafe(found.l2Address)
}

function ProposeForm({
  record,
  state,
  summary,
  me,
  done,
}: {
  record: PotRecord
  state: PotState
  summary: PotSummary
  me: string
  done: () => void
}) {
  const session = useSession()
  const decimals = useDecimals()
  const others = state.members.filter(
    (m) => m.account.toString().toLowerCase() !== me.toLowerCase(),
  )
  const [to, setTo] = useState<string>(others[0]?.account.toString() ?? "")
  const [tag, setTag] = useState("")
  const someoneElse = to === ""

  const propose = async (amount: bigint, label: string) => {
    try {
      const recipient = someoneElse
        ? await recipientOf(session, tag)
        : AztecAddress.fromStringUnsafe(to)
      await proposePayment(
        session,
        record,
        { recipient, amount, validUntil: state.config.expiresAt },
        fmt(copy.proposeSummary, { amount: label }),
      )
      done()
    } catch (e) {
      showReportableError(e, "pot:propose")
    }
  }

  return (
    <section className={shared.card}>
      <span className={styles.label}>{copy.to}</span>
      <div className={shared.segments} role="radiogroup" aria-label={copy.to}>
        {others.map((m) => (
          <MemberChoice
            key={m.account.toString()}
            account={m.account.toString()}
            {...(m.tag ? { tag: m.tag } : {})}
            me={me}
            on={to === m.account.toString()}
            pick={() => setTo(m.account.toString())}
          />
        ))}
        <button
          type="button"
          role="radio"
          aria-checked={someoneElse}
          className={`zkm-btn-reset ${shared.segment}`}
          data-on={someoneElse || undefined}
          onClick={() => setTo("")}
        >
          {copy.someoneElse}
        </button>
      </div>
      {someoneElse && (
        <TextField
          label={copy.tag}
          placeholder={copy.tagPlaceholder}
          value={tag}
          onChange={setTag}
        />
      )}
      <span className={shared.hint}>
        {fmt(copy.inPot, { amount: usdAtomic(summary.balance, decimals) })}
      </span>
      <PotAmountForm
        initial=""
        limit={(atomic) => (atomic > summary.balance ? copy.overPot : undefined)}
        action={(amount) => (amount ? fmt(copy.proposeAmount, { amount }) : copy.propose)}
        run={propose}
        testId="pot-propose"
      />
      <span className={shared.hint}>
        {fmt(copy.proposeHint, { threshold: state.config.threshold })}
      </span>
    </section>
  )
}

/** What a member does with an open pot: add funds or propose a payment. An invitee joins first. */
export function PotActions({
  record,
  state,
  summary,
  me,
}: {
  record: PotRecord
  state: PotState
  summary: PotSummary
  me: string
}) {
  const session = useSession()
  const [mode, setMode] = useState<Mode>()
  if (!summary.me) {
    return <PotJoinCard state={state} join={(amount) => joinPot(session, record, amount)} />
  }
  const held = summary.me.shares
  const toggle = (next: Mode) => setMode(mode === next ? undefined : next)
  return (
    <>
      <div className={shared.pair}>
        <PrimaryGradientButton title={copy.add} onClick={() => toggle("add")} testId="pot-add" />
        <PrimaryGradientButton
          title={copy.propose}
          buttonStyle="dark"
          onClick={() => toggle("propose")}
          testId="pot-propose-open"
        />
      </div>
      {mode === "add" && (
        <section className={shared.card}>
          <PotAmountForm
            initial=""
            limit={(atomic) =>
              held + atomic > state.config.transferCap ? copy.overCap : undefined
            }
            action={(amount) => (amount ? fmt(copy.addTo, { amount }) : copy.add)}
            run={async (atomic, label) => {
              try {
                await addToPot(session, record, atomic, label)
                setMode(undefined)
              } catch (e) {
                showReportableError(e, "pot:add")
              }
            }}
            testId="pot-add-send"
          />
        </section>
      )}
      {mode === "propose" && (
        <ProposeForm
          record={record}
          state={state}
          summary={summary}
          me={me}
          done={() => setMode(undefined)}
        />
      )}
    </>
  )
}
