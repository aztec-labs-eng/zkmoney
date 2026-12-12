import { useState } from "react"
import { GradientText, PrimaryGradientButton, Spinner, TextField } from "@obsidion/web-ds"
import { cardFailureWords } from "@obsidion/wallet-features/card/cardFailure"
import { groupedPan } from "@obsidion/wallet-features/card/cardDetails"
import {
  selectActiveCard,
  selectBalances,
  selectCardStep,
  selectRequests,
  units,
  type CardStep,
} from "@obsidion/wallet-features/card/cardSetup"
import copy from "@obsidion/wallet-features/card/card.copy"
import type { CardFlow, Kyc } from "@obsidion/wallet-features/flows/card/cardFlow"
import type { CardState } from "@obsidion/wallet-features/flows/card/cardTransition"
import { fmt } from "../../../lib/fmt"
import styles from "./CardScreen.module.css"

const EMPTY_KYC: Kyc = {
  firstName: "",
  lastName: "",
  birthDate: "",
  email: "",
  country: "",
  address: "",
  city: "",
  postalCode: "",
}

type Flow = Pick<
  CardFlow,
  | "refresh"
  | "apply"
  | "next"
  | "lock"
  | "unlock"
  | "fund"
  | "withdrawNow"
  | "requestWithdrawal"
  | "executeWithdrawal"
  | "setCaps"
  | "replaceCard"
  | "recover"
  | "showDetails"
  | "hideDetails"
  | "dismiss"
>

/** The card section: the setup steps until the card works, then its figures and controls. */
export function CardView({
  state,
  flow,
  nowSeconds,
}: {
  state: CardState
  flow: Flow
  nowSeconds: number
}) {
  if (state.phase === "loading") {
    return (
      <div className={styles.screen} data-testid="card-loading">
        <Spinner size={20} />
        <p className={styles.body}>{copy.loading}</p>
      </div>
    )
  }
  if (state.phase === "failed") {
    return (
      <div className={styles.screen} data-testid="card-failed">
        <p className={styles.error}>{copy.failed}</p>
        <PrimaryGradientButton title={copy.retry} onClick={() => void flow.refresh()} />
      </div>
    )
  }
  const step = selectCardStep(state.facts)
  return (
    <div className={styles.screen} data-testid="card-screen" data-step={step}>
      <GradientText size={28} weight={600} className={styles.title}>
        {copy.title}
      </GradientText>
      {state.failure && (
        <p className={styles.error} role="alert" data-testid="card-error">
          {cardFailureWords(state.failure)}{" "}
          <button type="button" className={styles.link} onClick={flow.dismiss}>
            {copy.dismiss}
          </button>
        </p>
      )}
      {state.busy && (
        <p className={styles.busy} data-testid="card-busy">
          <Spinner size={14} /> {copy.busy[state.busy]}
        </p>
      )}
      {step === "ready" ? (
        <Ready state={state} flow={flow} nowSeconds={nowSeconds} />
      ) : (
        <Setup step={step} state={state} flow={flow} />
      )}
      <Recovery state={state} flow={flow} />
    </div>
  )
}

function Setup({
  step,
  state,
  flow,
}: {
  step: Exclude<CardStep, "ready">
  state: CardState
  flow: Flow
}) {
  if (step === "apply") return <Apply busy={!!state.busy} flow={flow} />
  const words = copy.step[step]
  const card = selectActiveCard(state.facts.cards)
  const waiting = step === "register" && card?.registration === "pending"
  return (
    <section className={styles.panel} data-testid={`card-step-${step}`}>
      <h2 className={styles.heading}>{words.title}</h2>
      <p className={styles.body}>{words.body}</p>
      {"action" in words && (
        <PrimaryGradientButton
          title={words.action}
          isLoading={!!state.busy}
          onClick={() => void (step === "applicationPending" ? flow.refresh() : flow.next())}
          testId="card-next"
        />
      )}
      {waiting && (
        <button type="button" className={styles.link} onClick={() => void flow.refresh()}>
          {copy.refresh}
        </button>
      )}
    </section>
  )
}

function Apply({ busy, flow }: { busy: boolean; flow: Flow }) {
  const [kyc, setKyc] = useState<Kyc>(EMPTY_KYC)
  const [accepted, setAccepted] = useState(false)
  const field = (key: keyof Kyc, inputMode?: "email") => (
    <TextField
      key={key}
      label={copy.kyc[key]}
      value={kyc[key]}
      inputMode={inputMode}
      onChange={(value) => setKyc({ ...kyc, [key]: value })}
    />
  )
  return (
    <section className={styles.panel} data-testid="card-step-apply">
      <h2 className={styles.heading}>{copy.step.apply.title}</h2>
      <p className={styles.body}>{copy.step.apply.body}</p>
      {(Object.keys(EMPTY_KYC) as (keyof Kyc)[]).map((key) =>
        field(key, key === "email" ? "email" : undefined),
      )}
      <h3 className={styles.heading}>{copy.disclosures.heading}</h3>
      <ul className={styles.list}>
        {copy.disclosures.items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
      <label className={styles.checkbox}>
        <input
          type="checkbox"
          data-testid="card-accept"
          checked={accepted}
          onChange={(e) => setAccepted(e.target.checked)}
        />
        {copy.disclosures.accept}
      </label>
      <PrimaryGradientButton
        title={copy.step.apply.action}
        isLoading={busy}
        isDisabled={!accepted}
        onClick={() => void flow.apply(kyc, accepted)}
        testId="card-apply"
      />
    </section>
  )
}

function Ready({ state, flow, nowSeconds }: { state: CardState; flow: Flow; nowSeconds: number }) {
  const card = selectActiveCard(state.facts.cards)
  const balances = state.figures && selectBalances(state.figures)
  const requests = state.vault ? selectRequests(state.vault.requests, nowSeconds) : []
  return (
    <>
      <section className={styles.panel} data-testid="card-balances">
        <div className={styles.rowLabel}>{copy.balances.available}</div>
        <div className={styles.figure}>{balances?.available ?? units(0n)}</div>
        {balances && (
          <>
            <Row label={copy.balances.credit} value={balances.credit} />
            <Row label={copy.balances.deposited} value={balances.deposited} />
            <Row label={copy.balances.withdrawable} value={balances.withdrawable} />
            {balances.pending.count > 0 && (
              <p className={styles.body}>
                {fmt(copy.balances.pending, {
                  count: balances.pending.count,
                  held: balances.pending.held,
                })}
              </p>
            )}
            {balances.held.map((h) => (
              <Row
                key={h.reason}
                label={copy.balances.held[h.reason as keyof typeof copy.balances.held] ?? h.reason}
                value={h.amount}
              />
            ))}
          </>
        )}
      </section>

      {card && (
        <section className={styles.panel} data-testid="card-card">
          <h2 className={styles.heading}>{copy.card.heading}</h2>
          <Row label={card.locked ? copy.card.locked : copy.card.active} value="" />
          {state.secrets && (
            <div data-testid="card-secrets">
              <div className={styles.rowLabel}>{copy.card.number}</div>
              <div className={styles.pan}>{groupedPan(state.secrets.pan)}</div>
              <div className={styles.rowLabel}>{copy.card.cvc}</div>
              <div className={styles.pan}>{state.secrets.cvc}</div>
            </div>
          )}
          <div className={styles.actions}>
            <PrimaryGradientButton
              title={card.locked ? copy.card.unlock : copy.card.lock}
              buttonStyle="secondary"
              isDisabled={!!state.busy}
              onClick={() =>
                void (card.locked ? flow.unlock(card.card_id) : flow.lock(card.card_id))
              }
              testId="card-lock"
            />
            <PrimaryGradientButton
              title={state.secrets ? copy.card.hideDetails : copy.card.showDetails}
              buttonStyle="secondary"
              onClick={() =>
                state.secrets ? flow.hideDetails() : void flow.showDetails(card.card_id)
              }
              testId="card-details"
            />
            <PrimaryGradientButton
              title={copy.card.replace}
              buttonStyle="secondary"
              isDisabled={!!state.busy}
              onClick={() => void flow.replaceCard()}
              testId="card-replace"
            />
          </div>
        </section>
      )}

      <AmountForm
        testId="card-fund"
        heading={copy.fund.heading}
        note={copy.fund.note}
        action={copy.fund.action}
        busy={!!state.busy}
        onSubmit={(amount) => void flow.fund(amount)}
      />

      <section className={styles.panel} data-testid="card-withdraw">
        <h2 className={styles.heading}>{copy.withdraw.heading}</h2>
        <WithdrawForms busy={!!state.busy} flow={flow} />
        {requests.length > 0 && <h3 className={styles.heading}>{copy.withdraw.requests}</h3>}
        {requests.map((r) => (
          <div key={`${r.due}-${r.amount}`} className={styles.row} data-testid="card-request">
            <span>{r.amount}</span>
            <span className={styles.rowLabel}>
              {fmt(copy.withdraw.due, { date: new Date(r.due * 1000).toLocaleString() })}
            </span>
            <button
              type="button"
              className={styles.link}
              disabled={!r.ready || !!state.busy}
              onClick={() => void flow.executeWithdrawal()}
            >
              {r.ready ? copy.withdraw.execute : copy.withdraw.notDue}
            </button>
          </div>
        ))}
      </section>

      <CapsForm state={state} flow={flow} />

      <section className={styles.panel} data-testid="card-history">
        <h2 className={styles.heading}>{copy.history.heading}</h2>
        {(state.history?.approvals.length ?? 0) + (state.history?.shortfalls.length ?? 0) === 0 && (
          <p className={styles.body}>{copy.history.empty}</p>
        )}
        {state.history?.approvals.map((a) => (
          <div key={a.provider_tx_id} className={styles.row}>
            <span>{copy.history.purchase}</span>
            <span>{units(a.authorized_units)}</span>
            <span className={styles.rowLabel}>
              {copy.history.status[a.status as keyof typeof copy.history.status] ?? a.status}
            </span>
          </div>
        ))}
        {state.history?.shortfalls.map((s) => (
          <div key={s.tx_id} className={styles.row}>
            <span>{copy.history.shortfall}</span>
            <span>{units(s.amount_units)}</span>
          </div>
        ))}
      </section>
    </>
  )
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className={styles.row}>
      <span className={styles.rowLabel}>{label}</span>
      <span>{value}</span>
    </div>
  )
}

function AmountForm({
  testId,
  heading,
  note,
  action,
  busy,
  onSubmit,
}: {
  testId: string
  heading: string
  note: string
  action: string
  busy: boolean
  onSubmit: (amount: string) => void
}) {
  const [amount, setAmount] = useState("")
  return (
    <section className={styles.panel} data-testid={testId}>
      <h2 className={styles.heading}>{heading}</h2>
      <p className={styles.body}>{note}</p>
      <TextField
        label={copy.fund.amount}
        inputMode="decimal"
        value={amount}
        onChange={setAmount}
        onSubmit={() => onSubmit(amount)}
      />
      <PrimaryGradientButton
        title={action}
        isDisabled={busy || amount === ""}
        onClick={() => onSubmit(amount)}
        testId={`${testId}-submit`}
      />
    </section>
  )
}

function WithdrawForms({ busy, flow }: { busy: boolean; flow: Flow }) {
  const [amount, setAmount] = useState("")
  return (
    <>
      <TextField
        label={copy.withdraw.amount}
        inputMode="decimal"
        value={amount}
        onChange={setAmount}
      />
      <p className={styles.body}>{copy.withdraw.fastNote}</p>
      <PrimaryGradientButton
        title={copy.withdraw.fast}
        isDisabled={busy || amount === ""}
        onClick={() => void flow.withdrawNow(amount)}
        testId="card-withdraw-fast"
      />
      <p className={styles.body}>{copy.withdraw.independentNote}</p>
      <PrimaryGradientButton
        title={copy.withdraw.independent}
        buttonStyle="secondary"
        isDisabled={busy || amount === ""}
        onClick={() => void flow.requestWithdrawal(amount)}
        testId="card-withdraw-request"
      />
    </>
  )
}

function CapsForm({ state, flow }: { state: CardState; flow: Flow }) {
  const current = state.vault?.caps
  const dollars = (amount: bigint | undefined) =>
    amount === undefined ? "" : String(Number(amount / 10n ** 16n) / 100)
  const [perTx, setPerTx] = useState(dollars(current?.perTx))
  const [perDay, setPerDay] = useState(dollars(current?.perDay))
  return (
    <section className={styles.panel} data-testid="card-caps">
      <h2 className={styles.heading}>{copy.caps.heading}</h2>
      <TextField label={copy.caps.perTx} inputMode="decimal" value={perTx} onChange={setPerTx} />
      <TextField label={copy.caps.perDay} inputMode="decimal" value={perDay} onChange={setPerDay} />
      <p className={styles.body}>{copy.caps.note}</p>
      <PrimaryGradientButton
        title={copy.caps.apply}
        buttonStyle="secondary"
        isDisabled={!!state.busy}
        onClick={() => void flow.setCaps(perTx, perDay)}
        testId="card-caps-submit"
      />
    </section>
  )
}

function Recovery({ state, flow }: { state: CardState; flow: Flow }) {
  const found = state.found
  return (
    <section className={styles.panel} data-testid="card-recovery">
      <h2 className={styles.heading}>{copy.recovery.heading}</h2>
      <p className={styles.body}>{copy.recovery.body}</p>
      <PrimaryGradientButton
        title={copy.recovery.action}
        buttonStyle="secondary"
        isDisabled={!!state.busy}
        onClick={() => void flow.recover()}
        testId="card-recover"
      />
      {found && found.length === 0 && <p className={styles.body}>{copy.recovery.none}</p>}
      {found && found.length > 0 && (
        <>
          <p className={styles.body}>
            {fmt(found.length === 1 ? copy.recovery.found : copy.recovery.foundMany, {
              count: found.length,
            })}
          </p>
          {found.map((v) => (
            <div key={v.address} className={styles.row} data-testid="card-found">
              <span>
                {v.address.slice(0, 10)}…{v.address.slice(-6)}
              </span>
            </div>
          ))}
        </>
      )}
    </section>
  )
}
