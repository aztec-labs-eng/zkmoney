import { useState, type ReactNode } from "react"
import { bestEffortSync } from "@obsidion/core/errors"
import { GradientText, PrimaryGradientButton, TextField } from "@obsidion/web-ds"
import {
  failureText,
  type CardController,
  type CardView,
} from "@obsidion/wallet-features/flows/card/cardController"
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
  parseDollars,
} from "@obsidion/wallet-features/card/cardFormat"
import { deviceStorage } from "../../platform/storage/rollupStorage"
import { useSession } from "../../session/session"
import { devIdentityProof, testIdentityProof } from "./testIdentity"
import styles from "./CardScreen.module.css"

type Ready = Extract<CardView, { phase: "ready" }>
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
          {card.sandbox && <SandboxPanel card={card} sim={card.sandbox} view={view} />}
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
        </Section>
      )
    case "ready":
      return <ReadyBody card={card} view={view} />
  }
}

function ReadyBody({ card, view }: { card: CardController; view: Ready }) {
  const [tab, setTab] = useState<Tab>("card")
  const step = nextStep(view.status)
  const running = view.busy !== undefined
  return (
    <>
      <Notice text={view.notice} />
      {step === "apply" && <ApplyPanel card={card} view={view} />}
      {(step === "waiting" || step === "declined") && (
        <Section title={copy.apply.title}>
          <p className={styles.muted}>{applicationText(view.status.application)}</p>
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
          {tab === "card" && <DetailsPanel card={card} view={view} />}
          {tab === "fund" && <FundPanel card={card} view={view} />}
          {tab === "withdraw" && <WithdrawPanel card={card} view={view} />}
          {tab === "limits" && <LimitsPanel card={card} view={view} />}
          {tab === "history" && <HistoryPanel card={card} view={view} />}
          {tab === "recovery" && <RecoveryPanel card={card} view={view} />}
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
        onClick={() => void card.apply(card.sandbox ? devIdentityProof : testIdentityProof)}
      />
    </Section>
  )
}

function DetailsPanel({ card, view }: { card: CardController; view: Ready }) {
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

function WithdrawPanel({ card, view }: { card: CardController; view: Ready }) {
  const [fast, setFast] = useState("")
  const [slow, setSlow] = useState("")
  const exit = view.limits?.exit
  const due = exit?.ready === true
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

function RecoveryPanel({ card, view }: { card: CardController; view: Ready }) {
  const [previous, setPrevious] = useState("")
  const [owner, setOwner] = useState("")
  const busy = view.busy === "recover"
  return (
    <Section title={copy.recovery.title}>
      <p className={styles.muted}>
        {fillCopy(copy.recovery.body, { delay: formatDuration(view.changeDelay) })}
      </p>
      {view.limits?.controllerPending && <p className={styles.muted}>{copy.recovery.pending}</p>}
      <TextField label={copy.recovery.previous} value={previous} onChange={setPrevious} />
      <TextField label={copy.recovery.owner} value={owner} onChange={setOwner} />
      <div className={styles.actions}>
        <PrimaryGradientButton
          title={busy ? copy.recovery.working : copy.recovery.recover}
          isLoading={busy}
          onClick={() => void card.recover(previous, owner)}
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

/** The saved sim token. Storage can be blocked or empty, so a failed read is no token. */
const readSimToken = (): string | undefined =>
  bestEffortSync(
    "storage.unavailable",
    () => deviceStorage.getItem("webwallet.card-sim-token"),
    null,
  ) ?? undefined

/** Saves the token, or forgets it. Where storage fails, the token lasts until the page closes. */
function writeSimToken(token: string | undefined) {
  bestEffortSync(
    "storage.unavailable",
    () =>
      token
        ? deviceStorage.setItem("webwallet.card-sim-token", token)
        : deviceStorage.removeItem("webwallet.card-sim-token"),
    undefined,
  )
}

/** Only in the test environment: make a purchase, settle it, and refund it from the browser. */
function SandboxPanel({
  card,
  sim,
  view,
}: {
  card: CardController
  sim: NonNullable<CardController["sandbox"]>
  view: CardView
}) {
  const [token, setToken] = useState(() => {
    // The saved token goes to the sim before any action of the card tab can need it.
    const saved = readSimToken()
    sim.setToken(saved)
    return saved ?? ""
  })
  const [amount, setAmount] = useState("10")
  const [mcc, setMcc] = useState("5411")
  const [last, setLast] = useState<{ txnId: string; cents: bigint } | undefined>()
  const [note, setNote] = useState<string | undefined>()
  const [working, setWorking] = useState(false)

  const ready = view.phase === "ready" ? view : undefined
  const cardId = ready?.status.card?.cardId
  // The purchase of this panel, or else the newest one in the loaded history.
  const latest =
    last ??
    ready?.history?.transactions
      .slice()
      .sort((a, b) => b.at.localeCompare(a.at))
      .map((t) => ({
        txnId: t.id,
        cents: t.clearedCents > 0n ? t.clearedCents : t.authorizedCents,
      }))
      .at(0)

  const run = async (work: () => Promise<string>) => {
    setWorking(true)
    try {
      setNote(await work())
      if (ready) await card.loadHistory()
    } catch (err) {
      setNote(failureText(err))
    } finally {
      setWorking(false)
    }
  }
  const save = () => {
    sim.setToken(token)
    writeSimToken(sim.token())
    setNote(undefined)
  }
  const forget = () => {
    setToken("")
    sim.setToken(undefined)
    writeSimToken(undefined)
  }

  return (
    <Section title={copy.sandbox.title}>
      <p className={styles.muted}>{copy.sandbox.body}</p>
      <Notice text={note} />
      <TextField label={copy.sandbox.token} value={token} onChange={setToken} />
      <div className={styles.actions}>
        <PrimaryGradientButton title={copy.sandbox.save} buttonStyle="secondary" onClick={save} />
        <PrimaryGradientButton title={copy.sandbox.forget} buttonStyle="plain" onClick={forget} />
      </div>
      <TextField
        label={copy.sandbox.amount}
        value={amount}
        onChange={setAmount}
        inputMode="decimal"
      />
      <TextField label={copy.sandbox.mcc} value={mcc} onChange={setMcc} />
      <div className={styles.actions}>
        <PrimaryGradientButton
          title={copy.sandbox.purchase}
          isLoading={working}
          onClick={() =>
            void run(async () => {
              const cents = parseDollars(amount)
              if (cents === undefined) return copy.error.amountZero
              if (!cardId) return copy.sandbox.noCard
              const r = await sim.authorize({ cardId, cents, mcc })
              setLast({ txnId: r.txnId, cents })
              return r.approved ? copy.sandbox.approved : copy.sandbox.declined
            })
          }
        />
        <PrimaryGradientButton
          title={copy.sandbox.settle}
          buttonStyle="secondary"
          isDisabled={working}
          onClick={() =>
            void run(async () => {
              if (!latest) return copy.sandbox.noPurchase
              await sim.settle(latest.txnId)
              return copy.sandbox.settled
            })
          }
        />
        <PrimaryGradientButton
          title={copy.sandbox.refund}
          buttonStyle="secondary"
          isDisabled={working}
          onClick={() =>
            void run(async () => {
              if (!latest || !cardId) return copy.sandbox.noPurchase
              await sim.refund({ cardId, cents: latest.cents })
              return copy.sandbox.refunded
            })
          }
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
