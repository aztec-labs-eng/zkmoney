import { useState } from "react"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { normalizeTag, WalletError, type PotRecord, type PotSummary } from "@obsidion/front-core"
import { POT_LABEL_MAX_BYTES, type PotState } from "@obsidion/sdk"
import { PrimaryGradientButton, TextField } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { Segment, Segments } from "../../../ui/Segment/Segment"
import { resolveTagForCommit } from "../../contacts/registryResolution"
import { PotAmountForm } from "../PotAmountForm/PotAmountForm"
import { PotJoinCard } from "../PotJoinCard/PotJoinCard"
import { reportPotError } from "../potErrors"
import { addToPot, joinPot, proposePayment } from "../potFlows"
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
    <Segment on={on} pick={pick}>
      {name}
    </Segment>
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
  /** The proposal shows on the pot. */
  done: () => void
}) {
  const session = useSession()
  const others = state.members.filter(
    (m) => m.account.toString().toLowerCase() !== me.toLowerCase(),
  )
  const [to, setTo] = useState<string>(others[0]?.account.toString() ?? "")
  const [tag, setTag] = useState("")
  const [label, setLabel] = useState("")
  const someoneElse = to === ""
  const what = label.trim()
  const long = new TextEncoder().encode(what).length > POT_LABEL_MAX_BYTES

  const propose = async (amount: bigint, shown: string) => {
    try {
      const recipient = someoneElse
        ? await recipientOf(session, tag)
        : AztecAddress.fromStringUnsafe(to)
      await proposePayment(
        session,
        record,
        { recipient, amount, validUntil: state.config.expiresAt, label: what },
        fmt(copy.proposeSummary, { amount: shown, label: what }),
        done,
      )
    } catch (e) {
      reportPotError(e, "pot:propose")
    }
  }

  return (
    <section className={shared.card}>
      <TextField
        label={copy.label}
        placeholder={copy.labelPlaceholder}
        value={label}
        onChange={setLabel}
        error={long ? copy.labelLong : undefined}
      />
      <span className={styles.label}>{copy.to}</span>
      <Segments label={copy.to}>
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
        <Segment on={someoneElse} pick={() => setTo("")}>
          {copy.someoneElse}
        </Segment>
      </Segments>
      {someoneElse && (
        <TextField
          label={copy.tag}
          placeholder={copy.tagPlaceholder}
          value={tag}
          onChange={setTag}
        />
      )}
      <PotAmountForm
        spends={{ pot: summary.balance }}
        initial=""
        // A run pays in one token transfer.
        limit={(atomic) => (atomic > state.config.transferCap ? copy.overTransfer : undefined)}
        action={(amount) => (amount ? fmt(copy.proposeAmount, { amount }) : copy.propose)}
        run={propose}
        incomplete={!what || long}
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
            spends="wallet"
            initial=""
            limit={(atomic) =>
              held + atomic > state.config.transferCap ? copy.overCap : undefined
            }
            action={(amount) => (amount ? fmt(copy.addTo, { amount }) : copy.add)}
            run={async (atomic, label) => {
              try {
                await addToPot(session, record, { amount: atomic, label, held }, () =>
                  setMode(undefined),
                )
              } catch (e) {
                reportPotError(e, "pot:add")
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
