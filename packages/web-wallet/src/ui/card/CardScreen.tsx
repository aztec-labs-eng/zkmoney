import { useState, type ReactNode } from "react"
import { GradientText, PrimaryGradientButton, TextField } from "@obsidion/web-ds"
import type { CardController, CardView } from "@obsidion/wallet-features/flows/card/cardController"
import type { CardSession } from "@obsidion/wallet-features/flows/card/cardWiring"
import { useCardController } from "@obsidion/wallet-features/flows/card/useCardController"
import copy from "@obsidion/wallet-features/card/card.copy"
import {
  applicationText,
  cardState,
  declineText,
  fillCopy,
  formatApplyAt,
  formatCents,
  formatDuration,
  heldReasons,
  nextStep,
} from "@obsidion/wallet-features/card/cardFormat"
import { useSession } from "../../session/session"
import { testIdentityProof } from "./testIdentity"
import styles from "./CardScreen.module.css"

type Ready = Extract<CardView, { phase: "ready" }>
/** A ready view whose Card System status loaded. */
type WithStatus = Ready & { status: NonNullable<Ready["status"]> }
type Tab = "card" | "fund" | "withdraw" | "limits" | "history" | "recovery"

/** The card tab: set up the Vault, apply, turn the card on, and manage it. */
export function CardScreen() {
  const session = useSession()
  const { card, view } = useCardController(session as unknown as CardSession)
  return (
    <div className="ww-panel">
      <div className="ww-panel__head">
        <GradientText size={24} weight={700}>
          {copy.title}
        </GradientText>
      </div>
      <div className="ww-panel__scroll">
        <div className={styles.body}>
          <CardBody card={card} view={view} />
        </div>
      </div>
    </div>
  )
}

function CardBody({ card, view }: { card: CardController; view: CardView }) {
  switch (view.phase) {
    case "loading":
      return <p className={styles.muted}>{copy.loading}</p>
    case "unavailable":
      return (
        <Section title={copy.title}>
          <p className={styles.muted}>{copy.unavailable[view.reason]}</p>
          {view.reason === "error" && (
            <PrimaryGradientButton
              title={copy.retry}
              buttonStyle="secondary"
              onClick={() => void card.load()}
            />
          )}
        </Section>
      )
    case "setup":
      return (
        <Section title={copy.setup.title}>
          <p className={styles.muted}>{copy.setup.body}</p>
          <Notice text={view.notice} />
          <PrimaryGradientButton
            title={view.busy === "setUp" ? copy.setup.working : copy.setup.action}
            isLoading={view.busy === "setUp"}
            onClick={() => void card.setUp()}
          />
          <RecoveryPanel
            card={card}
            busy={view.busy === "recover"}
            changeDelay={view.changeDelay}
            pending={false}
          />
        </Section>
      )
    case "ready":
      return <ReadyBody card={card} view={view} />
  }
}

function ReadyBody({ card, view }: { card: CardController; view: Ready }) {
  const [tab, setTab] = useState<Tab>("card")
  const running = view.busy !== undefined
  if (!view.status) {
    // The Card System does not answer: the Vault's own controls still work.
    return (
      <>
        <Notice text={view.notice} />
        <Section title={copy.title}>
          <p className={styles.muted}>{copy.apiDown}</p>
          <PrimaryGradientButton
            title={copy.refresh}
            buttonStyle="secondary"
            isDisabled={running}
            onClick={() => void card.load()}
          />
        </Section>
        <SlowWithdrawPanel card={card} view={view} />
        <RecoveryPanel
          card={card}
          busy={view.busy === "recover"}
          changeDelay={view.changeDelay}
          pending={view.limits?.controllerPending === true}
        />
      </>
    )
  }
  const withStatus = view as WithStatus
  const step = nextStep(withStatus.status)
  return (
    <>
      <Notice text={view.notice} />
      {step === "apply" && <ApplyPanel card={card} view={withStatus} />}
      {(step === "waiting" || step === "declined") && (
        <Section title={copy.apply.title}>
          <p className={styles.muted}>{applicationText(withStatus.status.application)}</p>
          <PrimaryGradientButton
            title={copy.refresh}
            buttonStyle="secondary"
            isDisabled={running}
            onClick={() => void card.load()}
          />
        </Section>
      )}
      {step === "attach" && (
        <Section title={copy.attach.title}>
          <p className={styles.muted}>{copy.attach.body}</p>
          <PrimaryGradientButton
            title={view.busy === "attach" ? copy.attach.working : copy.attach.action}
            isLoading={view.busy === "attach"}
            onClick={() => void card.attach()}
          />
        </Section>
      )}
      {step === "card" && (
        <>
          <div className={styles.tabs}>
            {(["card", "fund", "withdraw", "limits", "history", "recovery"] as const).map((t) => (
              <PrimaryGradientButton
                key={t}
                title={TAB_TITLES[t]}
                buttonStyle={tab === t ? "gradient" : "secondary"}
                onClick={() => {
                  setTab(t)
                  if (t === "history") void card.loadHistory()
                }}
              />
            ))}
          </div>
          {tab === "card" && <DetailsPanel card={card} view={withStatus} />}
          {tab === "fund" && <FundPanel card={card} view={view} />}
          {tab === "withdraw" && <WithdrawPanel card={card} view={withStatus} />}
          {tab === "limits" && <LimitsPanel card={card} view={view} />}
          {tab === "history" && <HistoryPanel card={card} view={view} />}
          {tab === "recovery" && (
            <RecoveryPanel
              card={card}
              busy={view.busy === "recover"}
              changeDelay={view.changeDelay}
              pending={view.limits?.controllerPending === true}
            />
          )}
        </>
      )}
    </>
  )
}

const TAB_TITLES: Record<Tab, string> = {
  card: copy.details.title,
  fund: copy.fund.title,
  withdraw: copy.withdraw.title,
  limits: copy.limits.title,
  history: copy.history.title,
  recovery: copy.recovery.title,
}

function ApplyPanel({ card, view }: { card: CardController; view: Ready }) {
  const [accepted, setAccepted] = useState(false)
  const busy = view.busy === "apply"
  return (
    <Section title={copy.apply.title}>
      <p className={styles.muted}>{copy.apply.body}</p>
      <p className={styles.muted}>{copy.apply.demoIdentity}</p>
      <label className={styles.check}>
        <input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} />
        {copy.apply.terms}
      </label>
      <PrimaryGradientButton
        title={busy ? copy.apply.working : copy.apply.action}
        isLoading={busy}
        isDisabled={!accepted}
        onClick={() => void card.apply(testIdentityProof)}
      />
    </Section>
  )
}

function DetailsPanel({ card, view }: { card: CardController; view: WithStatus }) {
  const { status, limits } = view
  const live = status.card
  const state = live ? cardState(live) : undefined
  const b = status.balances
  return (
    <>
      <Section title={copy.details.title}>
        {live && (
          <p className={styles.muted}>
            {fillCopy(copy.details.ending, { last4: live.last4 ?? "----" })}
            {" · "}
            {state?.label}
          </p>
        )}
        {state?.locks.map((lock) => (
          <p key={lock} className={styles.muted}>
            {copy.details.lockedBy[lock]}
          </p>
        ))}
        <span className={styles.muted}>{copy.details.available}</span>
        <span className={styles.big}>{formatCents(b.availableCents)}</span>
        <Row label={copy.details.withdrawable} value={formatCents(b.withdrawableCents)} />
        <Row label={copy.details.pending} value={formatCents(b.pendingCents)} />
        <Row label={copy.details.credit} value={formatCents(b.creditCents)} />
        {b.shortfallCents > 0n && (
          <Row label={copy.details.shortfall} value={formatCents(b.shortfallCents)} />
        )}
        <div className={styles.actions}>
          <PrimaryGradientButton
            title={live?.userLocked ? copy.actions.unlock : copy.actions.lock}
            buttonStyle="secondary"
            isLoading={view.busy === "lockToggle"}
            onClick={() => void card.toggleLock()}
          />
          <ReplaceButton card={card} busy={view.busy === "replace"} />
        </div>
      </Section>
      <Section title={copy.details.held.title}>
        <ul className={styles.list}>
          {heldReasons(b).map((line) => (
            <li key={line} className={styles.muted}>
              {line}
            </li>
          ))}
        </ul>
      </Section>
      {limits && (
        <Section title={copy.details.caps}>
          <Row label={copy.details.perTxn} value={formatCents(limits.caps.perTxnCents)} />
          <Row label={copy.details.perDay} value={formatCents(limits.caps.perDayCents)} />
          {limits.caps.pending && (
            <p className={styles.muted}>
              {fillCopy(copy.details.capsPending, {
                perTxn: formatCents(limits.caps.pending.perTxnCents),
                perDay: formatCents(limits.caps.pending.perDayCents),
                at: formatApplyAt(limits.caps.pending.applyAt),
              })}
            </p>
          )}
        </Section>
      )}
    </>
  )
}

/** A card is cancelled for good, so the replace button asks once more. */
function ReplaceButton({ card, busy }: { card: CardController; busy: boolean }) {
  const [asked, setAsked] = useState(false)
  return asked ? (
    <>
      <span className={styles.muted}>{copy.actions.replaceConfirm}</span>
      <PrimaryGradientButton
        title={copy.actions.replace}
        buttonStyle="danger"
        isLoading={busy}
        onClick={() => {
          setAsked(false)
          void card.replace()
        }}
      />
    </>
  ) : (
    <PrimaryGradientButton
      title={copy.actions.replace}
      buttonStyle="secondary"
      onClick={() => setAsked(true)}
    />
  )
}

function FundPanel({ card, view }: { card: CardController; view: Ready }) {
  const [amount, setAmount] = useState("")
  const busy = view.busy === "fund"
  return (
    <Section title={copy.fund.title}>
      <p className={styles.muted}>{copy.fund.body}</p>
      <TextField
        label={copy.fund.amount}
        value={amount}
        onChange={setAmount}
        inputMode="decimal"
        onSubmit={() => void card.fund(amount)}
      />
      <PrimaryGradientButton
        title={busy ? copy.fund.working : copy.fund.action}
        isLoading={busy}
        onClick={() => void card.fund(amount)}
      />
    </Section>
  )
}

function WithdrawPanel({ card, view }: { card: CardController; view: WithStatus }) {
  const [fast, setFast] = useState("")
  return (
    <>
      <Section title={copy.withdraw.fast.title}>
        <p className={styles.muted}>
          {fillCopy(copy.withdraw.fast.body, {
            amount: formatCents(view.status.balances.withdrawableCents),
          })}
        </p>
        <TextField
          label={copy.withdraw.amount}
          value={fast}
          onChange={setFast}
          inputMode="decimal"
        />
        <PrimaryGradientButton
          title={view.busy === "withdraw" ? copy.withdraw.fast.working : copy.withdraw.fast.action}
          isLoading={view.busy === "withdraw"}
          onClick={() => void card.withdrawFast(fast)}
        />
      </Section>
      <SlowWithdrawPanel card={card} view={view} />
    </>
  )
}

/** The independent withdrawal: it reads and writes the chain only, so it works with the Card System down. */
function SlowWithdrawPanel({ card, view }: { card: CardController; view: Ready }) {
  const [slow, setSlow] = useState("")
  const exit = view.limits?.exit
  const due = exit?.ready === true
  return (
    <>
      <Section title={copy.withdraw.slow.title}>
        <p className={styles.muted}>
          {fillCopy(copy.withdraw.slow.body, { delay: formatDuration(view.exitDelay) })}
        </p>
        {exit ? (
          <>
            <p className={styles.muted}>
              {fillCopy(due ? copy.withdraw.slow.ready : copy.withdraw.slow.open, {
                amount: formatCents(exit.requestedCents),
                at: formatApplyAt(exit.applyAt),
              })}
            </p>
            <div className={styles.actions}>
              {due && (
                <PrimaryGradientButton
                  title={copy.withdraw.slow.pay}
                  isLoading={view.busy === "slowWithdraw"}
                  onClick={() => void card.payExit()}
                />
              )}
              <PrimaryGradientButton
                title={copy.withdraw.slow.cancel}
                buttonStyle="secondary"
                isDisabled={view.busy === "slowWithdraw"}
                onClick={() => void card.cancelExit()}
              />
            </div>
          </>
        ) : null}
        <TextField
          label={copy.withdraw.amount}
          value={slow}
          onChange={setSlow}
          inputMode="decimal"
        />
        <PrimaryGradientButton
          title={copy.withdraw.slow.request}
          buttonStyle="secondary"
          isLoading={view.busy === "slowWithdraw"}
          onClick={() => void card.requestExit(slow)}
        />
      </Section>
    </>
  )
}

function LimitsPanel({ card, view }: { card: CardController; view: Ready }) {
  const [perTxn, setPerTxn] = useState("")
  const [perDay, setPerDay] = useState("")
  const caps = view.limits?.caps
  return (
    <Section title={copy.limits.title}>
      <p className={styles.muted}>
        {fillCopy(copy.limits.body, { delay: formatDuration(view.changeDelay) })}
      </p>
      {caps && (
        <>
          <Row label={copy.details.perTxn} value={formatCents(caps.perTxnCents)} />
          <Row label={copy.details.perDay} value={formatCents(caps.perDayCents)} />
        </>
      )}
      <TextField
        label={copy.limits.perTxn}
        value={perTxn}
        onChange={setPerTxn}
        inputMode="decimal"
      />
      <TextField
        label={copy.limits.perDay}
        value={perDay}
        onChange={setPerDay}
        inputMode="decimal"
      />
      <PrimaryGradientButton
        title={view.busy === "limits" ? copy.limits.working : copy.limits.action}
        isLoading={view.busy === "limits"}
        onClick={() => void card.requestCaps(perTxn, perDay)}
      />
    </Section>
  )
}

function HistoryPanel({ card, view }: { card: CardController; view: Ready }) {
  const history = view.history
  if (!history) return <p className={styles.muted}>{copy.loading}</p>
  return (
    <>
      <Section title={copy.history.title}>
        {history.transactions.length === 0 && <p className={styles.muted}>{copy.history.empty}</p>}
        <ul className={styles.list}>
          {history.transactions.map((t) => (
            <li key={t.id}>
              <Row
                label={t.merchant ?? t.kind}
                value={formatCents(t.clearedCents > 0n ? t.clearedCents : t.authorizedCents)}
              />
              <span className={styles.muted}>
                {(copy.history.status as Record<string, string>)[t.status] ?? t.status}
                {t.creditedCents > 0n
                  ? ` · ${fillCopy(copy.history.refund, { amount: formatCents(t.creditedCents) })}`
                  : ""}
              </span>{" "}
              <PrimaryGradientButton
                title={copy.history.dispute}
                buttonStyle="plain"
                onClick={() => void card.dispute(t.id)}
              />
            </li>
          ))}
        </ul>
      </Section>
      <Section title={copy.history.declines}>
        {history.declines.length === 0 && <p className={styles.muted}>{copy.history.noDeclines}</p>}
        <ul className={styles.list}>
          {history.declines.map((d) => (
            <li key={`${d.id}${d.at}`}>
              <Row label={declineText(d.reason)} value={formatCents(d.cents)} />
            </li>
          ))}
        </ul>
      </Section>
    </>
  )
}

function RecoveryPanel({
  card,
  busy,
  changeDelay,
  pending,
}: {
  card: CardController
  busy: boolean
  changeDelay: bigint
  pending: boolean
}) {
  const [owner, setOwner] = useState("")
  return (
    <Section title={copy.recovery.title}>
      <p className={styles.muted}>
        {fillCopy(copy.recovery.body, { delay: formatDuration(changeDelay) })}
      </p>
      {pending && <p className={styles.muted}>{copy.recovery.pending}</p>}
      <TextField label={copy.recovery.owner} value={owner} onChange={setOwner} />
      <div className={styles.actions}>
        <PrimaryGradientButton
          title={busy ? copy.recovery.working : copy.recovery.recover}
          isLoading={busy}
          onClick={() => void card.recover(owner)}
        />
        <PrimaryGradientButton
          title={copy.recovery.request}
          buttonStyle="secondary"
          isLoading={busy}
          onClick={() => void card.requestOwner(owner)}
        />
      </div>
    </Section>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className={styles.section}>
      <h2 className={styles.sectionTitle}>{title}</h2>
      {children}
    </section>
  )
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className={styles.row}>
      <span>{label}</span>
      <span className={styles.rowValue}>{value}</span>
    </div>
  )
}

function Notice({ text }: { text: string | undefined }) {
  return text ? (
    <div className={styles.notice} role="status">
      {text}
    </div>
  ) : null
}
