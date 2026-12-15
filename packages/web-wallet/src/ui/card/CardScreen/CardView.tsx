import { InfoBox, GradientToggle, PrimaryGradientButton, TextField } from "@obsidion/web-ds"
import { WalletError } from "@obsidion/core/errors"
import { errorCopy } from "@obsidion/wallet-features/errorCatalog"
import { formatDateLabel, formatTimeLabel } from "@obsidion/wallet-features/dateLabels"
import { useState, type ReactNode } from "react"
import { groupPan } from "../../../card/cardSecrets"
import { signedAmount, type CardScreenState } from "../../../card/cardState"
import type { CardController, CardViewState } from "../../../card/cardController"
import { formatUsd } from "../../../card/money"
import { fmt } from "../../../lib/fmt"
import copy from "./CardScreen.copy"
import styles from "./CardScreen.module.css"

type CardState = Extract<CardScreenState, { kind: "card" }>
type Panel = "fund" | "withdraw" | "exit" | "caps" | "replace" | null

const when = (seconds: number, nowMs: number) =>
  `${formatDateLabel(seconds * 1000, nowMs)}, ${formatTimeLabel(seconds * 1000)}`

/** The screen for a controller state. It takes no session, so a test renders it alone. */
export function CardView({
  state,
  controller,
  nowMs,
}: {
  state: CardViewState
  controller: CardController
  nowMs: number
}) {
  const busy = state.busy !== undefined
  const failure = state.error && errorCopy(new WalletError(state.error.code, undefined))
  return (
    <>
      {state.status === "loading" && <p className={styles.body}>{copy.loading}</p>}
      {state.status === "failed" && (
        <>
          <InfoBox tone="alert">{failure}</InfoBox>
          <PrimaryGradientButton title={copy.retry} onClick={() => void controller.load()} />
        </>
      )}
      {state.status === "ready" && (
        <Screen screen={state.screen} state={state} controller={controller} nowMs={nowMs} />
      )}
      {state.status === "ready" && state.error && <InfoBox tone="alert">{failure}</InfoBox>}
      {busy && <p className={styles.sub}>{copy.working}</p>}
    </>
  )
}

function Screen({
  screen,
  state,
  controller,
  nowMs,
}: {
  screen: CardScreenState
  state: CardViewState
  controller: CardController
  nowMs: number
}) {
  const busy = state.busy !== undefined
  const [country, setCountry] = useState("")
  switch (screen.kind) {
    case "apply":
      return (
        <div className={styles.hero}>
          <CardArt number={null} />
          <h2 className={styles.heading}>{copy.apply.heading}</h2>
          <p className={styles.body}>{copy.apply.body}</p>
          <TextField
            label={copy.apply.country}
            placeholder={copy.apply.countryPlaceholder}
            value={country}
            onChange={setCountry}
            autoCapitalize="characters"
          />
          <InfoBox>{copy.apply.identity}</InfoBox>
          <PrimaryGradientButton
            title={copy.apply.start}
            isDisabled={busy || country.trim().length !== 2}
            isLoading={busy}
            onClick={() => void controller.apply(country.trim().toUpperCase())}
            testId="card-apply"
          />
        </div>
      )
    case "pending":
      return (
        <div className={styles.hero}>
          <h2 className={styles.heading}>{copy.pending.heading}</h2>
          <p className={styles.body}>{copy.pending.body}</p>
          <PrimaryGradientButton
            title={copy.pending.check}
            buttonStyle="secondary"
            onClick={() => void controller.refresh()}
          />
        </div>
      )
    case "denied":
      return (
        <div className={styles.hero}>
          <h2 className={styles.heading}>{copy.denied.heading}</h2>
          <p className={styles.body}>{screen.reason ?? copy.denied.body}</p>
        </div>
      )
    case "setup":
      return <Setup step={screen.step} busy={busy} controller={controller} />
    case "card":
      return <CardTab card={screen} state={state} controller={controller} nowMs={nowMs} />
  }
}

function Setup({
  step,
  busy,
  controller,
}: {
  step: "create-card" | "register-card" | "add-funds"
  busy: boolean
  controller: CardController
}) {
  const [amount, setAmount] = useState("")
  return (
    <div className={styles.hero}>
      <h2 className={styles.heading}>{copy.setup.heading}</h2>
      {step === "create-card" && (
        <>
          <p className={styles.body}>{copy.setup.createBody}</p>
          <PrimaryGradientButton
            title={copy.setup.createButton}
            isLoading={busy}
            isDisabled={busy}
            onClick={() => void controller.issueCard()}
            testId="card-create"
          />
        </>
      )}
      {step === "register-card" && (
        <>
          <p className={styles.body}>{copy.setup.registerBody}</p>
          <PrimaryGradientButton
            title={copy.setup.registerButton}
            isLoading={busy}
            isDisabled={busy}
            onClick={() => void controller.registerCard()}
            testId="card-register"
          />
        </>
      )}
      {step === "add-funds" && (
        <AmountPanel
          title={copy.setup.fund}
          note={copy.setup.fundBody}
          button={copy.panel.fundButton}
          busy={busy}
          value={amount}
          onChange={setAmount}
          onSubmit={() => void controller.fund(amount)}
          testId="card-fund-submit"
        />
      )}
    </div>
  )
}

function CardTab({
  card,
  state,
  controller,
  nowMs,
}: {
  card: CardState
  state: CardViewState
  controller: CardController
  nowMs: number
}) {
  const busy = state.busy !== undefined
  const [panel, setPanel] = useState<Panel>(null)
  const [amount, setAmount] = useState("")
  const [perTxn, setPerTxn] = useState("")
  const [perDay, setPerDay] = useState("")
  const close = () => {
    setPanel(null)
    setAmount("")
  }
  const run = (flow: Promise<void>) => void flow.then(close)
  const details = state.details
  return (
    <>
      <div className={styles.hero}>
        <span className={styles.sub}>
          {copy.card.label} {fmt(copy.card.masked, { last4: card.card.last4 })}
          {card.locked ? ` · ${copy.card.locked}` : ""}
        </span>
        <span className={styles.balance} data-testid="card-available">
          ${formatUsd(card.available)}
        </span>
        <span className={styles.sub}>
          {fmt(copy.card.held, { amount: `$${formatUsd(card.held)}` })}
          {" · "}
          {fmt(copy.card.vaultTotal, { amount: `$${formatUsd(card.vaultTotal)}` })}
        </span>
        {card.cardCredit > 0n && (
          <span className={styles.credit}>
            {fmt(copy.card.credit, { amount: `$${formatUsd(card.cardCredit)}` })}
          </span>
        )}
        {card.shortfall > 0n && (
          <InfoBox tone="alert">
            {fmt(copy.card.shortfall, { amount: `$${formatUsd(card.shortfall)}` })}
          </InfoBox>
        )}
      </div>
      <CardArt
        number={details ? groupPan(details.pan) : fmt(copy.card.masked, { last4: card.card.last4 })}
      />
      {details && (
        <div className={styles.panel} data-testid="card-details">
          <span>
            {copy.card.number}: <span className={styles.mono}>{groupPan(details.pan)}</span>
          </span>
          <span>
            {copy.card.expiry}:{" "}
            <span className={styles.mono}>
              {details.expiryMonth}/{details.expiryYear}
            </span>
          </span>
          <span>
            {copy.card.cvv}: <span className={styles.mono}>{details.cvc}</span>
          </span>
        </div>
      )}
      <div className={styles.actions}>
        <PrimaryGradientButton
          title={copy.card.addFunds}
          isDisabled={busy}
          onClick={() => setPanel("fund")}
          testId="card-add-funds"
        />
        <PrimaryGradientButton
          title={copy.card.withdraw}
          buttonStyle="secondary"
          isDisabled={busy}
          onClick={() => setPanel("withdraw")}
          testId="card-withdraw"
        />
      </div>
      {card.waitingWithdrawal && (
        <InfoBox title={copy.panel.withdrawalWaiting}>
          {fmt(copy.panel.withdrawalWaitingBody, {
            amount: `$${formatUsd(card.waitingWithdrawal.amount)}`,
          })}
        </InfoBox>
      )}
      {card.exit && (
        <InfoBox>
          {card.exit.ready
            ? fmt(copy.panel.exitReady, { amount: `$${formatUsd(card.exit.amount)}` })
            : fmt(copy.panel.exitWaiting, {
                amount: `$${formatUsd(card.exit.amount)}`,
                time: when(card.exit.payoutAt, nowMs),
              })}
          {card.exit.ready && (
            <PrimaryGradientButton
              title={copy.panel.exitComplete}
              isDisabled={busy}
              onClick={() => void controller.completeExit()}
              testId="card-complete-exit"
            />
          )}
        </InfoBox>
      )}
      {card.pendingChanges.map((change) => (
        <InfoBox key={`${change.kind}-${change.effectiveAt}`}>
          {fmt(copy.panel.capsPending, { time: when(change.effectiveAt, nowMs) })}
        </InfoBox>
      ))}
      {panel === "fund" && (
        <AmountPanel
          title={copy.panel.fundTitle}
          note={copy.panel.fundNote}
          button={copy.panel.fundButton}
          busy={busy}
          value={amount}
          onChange={setAmount}
          onSubmit={() => run(controller.fund(amount))}
          onCancel={close}
          testId="card-fund-submit"
        />
      )}
      {panel === "withdraw" && (
        <>
          {card.withdrawBlockers.length > 0 && (
            <InfoBox>
              {fmt(copy.panel.cannotWithdraw, { reasons: card.withdrawBlockers.join("; ") })}
            </InfoBox>
          )}
          <AmountPanel
            title={copy.panel.withdrawTitle}
            note={copy.panel.withdrawNote}
            button={copy.panel.withdrawButton}
            busy={busy}
            value={amount}
            onChange={setAmount}
            onSubmit={() => run(controller.withdraw(amount))}
            onCancel={close}
            testId="card-withdraw-submit"
          />
        </>
      )}
      {panel === "exit" && (
        <AmountPanel
          title={copy.panel.exitTitle}
          note={copy.panel.exitNote}
          button={copy.panel.exitButton}
          busy={busy}
          value={amount}
          onChange={setAmount}
          onSubmit={() => run(controller.requestExit(amount))}
          onCancel={close}
          testId="card-exit-submit"
        />
      )}
      {panel === "caps" && (
        <Panel title={copy.panel.capsTitle} note={copy.panel.capsNote} onCancel={close}>
          <TextField
            label={copy.panel.perTxn}
            value={perTxn}
            onChange={setPerTxn}
            inputMode="decimal"
          />
          <TextField
            label={copy.panel.perDay}
            value={perDay}
            onChange={setPerDay}
            inputMode="decimal"
          />
          <PrimaryGradientButton
            title={copy.panel.capsButton}
            isDisabled={busy}
            onClick={() => run(controller.setCaps(perTxn, perDay))}
            testId="card-caps-submit"
          />
        </Panel>
      )}
      {panel === "replace" && (
        <Panel title={copy.panel.replaceTitle} note={copy.panel.replaceWarn} onCancel={close}>
          <p className={styles.body}>{copy.panel.replaceNote}</p>
          <PrimaryGradientButton
            title={copy.panel.replaceButton}
            buttonStyle="danger"
            isDisabled={busy}
            onClick={() => run(controller.replaceCard())}
            testId="card-replace-submit"
          />
        </Panel>
      )}
      <div className={styles.group}>
        <div className={styles.row}>
          <span className={styles.rowText}>
            <span>{copy.card.lock}</span>
            <span className={styles.sub}>{copy.card.lockBody}</span>
          </span>
          <GradientToggle
            isOn={card.locked}
            ariaLabel={copy.card.lock}
            onChange={(on) => void controller.setLocked(on)}
          />
        </div>
        <button className={styles.row} onClick={() => setPanel("replace")} type="button">
          <span className={styles.rowText}>
            <span>{copy.card.replace}</span>
            <span className={styles.sub}>{copy.card.replaceBody}</span>
          </span>
        </button>
        <button
          className={styles.row}
          onClick={() => (details ? controller.hideDetails() : void controller.showDetails())}
          type="button"
          data-testid="card-details-toggle"
        >
          <span>{details ? copy.card.hideDetails : copy.card.showDetails}</span>
        </button>
        <button className={styles.row} onClick={() => setPanel("caps")} type="button">
          <span>{copy.panel.capsTitle}</span>
        </button>
        <button className={styles.row} onClick={() => setPanel("exit")} type="button">
          <span>{copy.panel.exitTitle}</span>
        </button>
      </div>
      <div>
        <h3 className={styles.heading}>{copy.card.transactions}</h3>
        {card.transactions.length === 0 && (
          <p className={styles.body}>{copy.card.noTransactions}</p>
        )}
        {card.transactions.map((t) => {
          const amountUnits = signedAmount(t)
          return (
            <div className={styles.tx} key={t.id} data-testid="card-tx">
              <span className={styles.rowText}>
                <span>{t.merchant}</span>
                <span className={styles.sub}>
                  {t.status === "declined"
                    ? copy.card.declined
                    : t.status === "pending"
                    ? copy.card.pendingTx
                    : when(t.at, nowMs)}
                </span>
              </span>
              <span className={amountUnits > 0n ? styles.credit : styles.mono}>
                {fmt(amountUnits > 0n ? copy.card.credited : copy.card.charged, {
                  amount: formatUsd(amountUnits < 0n ? -amountUnits : amountUnits),
                })}
              </span>
            </div>
          )
        })}
      </div>
    </>
  )
}

function CardArt({ number }: { number: string | null }) {
  return (
    <div className={styles.art}>
      <span className={styles.artBrand}>{copy.card.brand}</span>
      <span className={styles.artNumber}>{number ?? copy.card.maskedNumber}</span>
    </div>
  )
}

function Panel({
  title,
  note,
  onCancel,
  children,
}: {
  title: string
  note: string
  onCancel?: (() => void) | undefined
  children: ReactNode
}) {
  return (
    <div className={styles.panel}>
      <h3 className={styles.heading}>{title}</h3>
      <p className={styles.body}>{note}</p>
      <div className={styles.fields}>{children}</div>
      {onCancel && (
        <PrimaryGradientButton title={copy.panel.cancel} buttonStyle="plain" onClick={onCancel} />
      )}
    </div>
  )
}

function AmountPanel({
  title,
  note,
  button,
  busy,
  value,
  onChange,
  onSubmit,
  onCancel,
  testId,
}: {
  title: string
  note: string
  button: string
  busy: boolean
  value: string
  onChange: (value: string) => void
  onSubmit: () => void
  onCancel?: (() => void) | undefined
  testId: string
}) {
  return (
    <Panel title={title} note={note} onCancel={onCancel}>
      <TextField
        label={copy.panel.amount}
        value={value}
        onChange={onChange}
        inputMode="decimal"
        onSubmit={onSubmit}
      />
      <PrimaryGradientButton
        title={button}
        isDisabled={busy || value.trim() === ""}
        isLoading={busy}
        onClick={onSubmit}
        testId={testId}
      />
    </Panel>
  )
}
