import { useState } from "react"
import { useStore } from "@obsidion/front-core/react"
import type { CardFlow } from "@obsidion/wallet-features/flows/card/cardFlow"
import {
  SETUP_PHASES,
  type CardHome,
  type CardState,
  type HomeNotice,
} from "@obsidion/wallet-features/card/cardFlowTransition"
import { usdAtomicFloor, usdFromCents } from "@obsidion/wallet-features/format"
import { fmt } from "../../../lib/fmt"
import copy from "@obsidion/wallet-features/card/CardScreen.copy"

/** The terms version that the application records. Replace it with the version the legal text carries. */
const TERMS_VERSION = "2026-12"

const dollarsToCents = (text: string): bigint | undefined => {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text.trim())
  if (!match) return undefined
  return BigInt(match[1] as string) * 100n + BigInt((match[2] ?? "").padEnd(2, "0") || "0")
}

function noticeText(notice: HomeNotice): string {
  switch (notice.code) {
    case "withdraw-refused":
      return fmt(copy.notice.withdrawRefused, {
        max: usdFromCents(notice.maxCents),
        reason: notice.reason,
      })
    case "unlock-refused":
      return fmt(copy.notice.unlockRefused, { reason: notice.reason })
    case "reveal-started":
      return copy.notice.revealStarted
    case "action-failed":
      return fmt(copy.notice.actionFailed, { message: notice.message })
  }
}

function ApplyForm({ flow, error }: { flow: CardFlow; error?: string }) {
  const [firstName, setFirstName] = useState("")
  const [lastName, setLastName] = useState("")
  const [accepted, setAccepted] = useState(false)
  return (
    <form
      data-testid="card-apply"
      onSubmit={(e) => {
        e.preventDefault()
        void flow.apply({ fields: { firstName, lastName }, termsVersion: TERMS_VERSION })
      }}
    >
      <h2>{copy.apply.title}</h2>
      <label>
        {copy.apply.firstName}
        <input value={firstName} onChange={(e) => setFirstName(e.target.value)} required />
      </label>
      <label>
        {copy.apply.lastName}
        <input value={lastName} onChange={(e) => setLastName(e.target.value)} required />
      </label>
      <label>
        <input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} />
        {copy.apply.disclosures}
      </label>
      {error && <p role="alert">{error}</p>}
      <button type="submit" disabled={!accepted || !firstName || !lastName}>
        {copy.apply.submit}
      </button>
    </form>
  )
}

function Figure({ label, atomic }: { label: string; atomic: bigint }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{usdAtomicFloor(atomic)}</dd>
    </div>
  )
}

function Amount({
  action,
  label,
  onSubmit,
}: {
  action: string
  label: string
  onSubmit: (cents: bigint) => void
}) {
  const [text, setText] = useState("")
  const cents = dollarsToCents(text)
  return (
    <form
      data-testid={`card-${action}`}
      onSubmit={(e) => {
        e.preventDefault()
        if (cents && cents > 0n) onSubmit(cents)
      }}
    >
      <input
        aria-label={copy.home.amountLabel}
        inputMode="decimal"
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <button type="submit" disabled={!cents || cents <= 0n}>
        {label}
      </button>
    </form>
  )
}

function Home({
  flow,
  home,
  busy,
  notice,
}: {
  flow: CardFlow
  home: CardHome
  busy?: string
  notice?: HomeNotice
}) {
  const { figures } = home
  const row = (t: CardHome["pendingTransactions"][number]) => (
    <li key={t.id}>
      {t.spend.merchantName ?? t.id} {usdFromCents(BigInt(Math.round(t.spend.amount)))}
    </li>
  )
  return (
    <div data-testid="card-home">
      <h2>
        {home.card.last4
          ? fmt(copy.home.cardEnding, { last4: home.card.last4 })
          : copy.home.cardPending}
      </h2>
      {home.locked && <p>{copy.home.locked}</p>}
      <dl>
        <Figure label={copy.home.withdrawable} atomic={figures.withdrawable} />
        <Figure label={copy.home.cardCredit} atomic={figures.cardCredit} />
        <Figure label={copy.home.spendable} atomic={figures.spendable} />
        {figures.arriving > 0n && <Figure label={copy.home.arriving} atomic={figures.arriving} />}
      </dl>
      {home.pendingWithdrawalCents > 0n && (
        <p>
          {fmt(copy.home.pendingWithdrawal, { amount: usdFromCents(home.pendingWithdrawalCents) })}
        </p>
      )}
      {busy && <p>{copy.home.busy}</p>}
      {notice && <p role="status">{noticeText(notice)}</p>}
      <fieldset disabled={busy !== undefined}>
        <Amount action="fund" label={copy.home.fund} onSubmit={(c) => void flow.fund(c)} />
        <Amount
          action="withdraw"
          label={copy.home.withdraw}
          onSubmit={(c) => void flow.withdraw(c)}
        />
        <Amount
          action="request"
          label={copy.home.requestWithdrawal}
          onSubmit={(c) => void flow.requestWithdrawal(c)}
        />
        <p>{copy.home.requestWithdrawalNote}</p>
        <button type="button" onClick={() => void (home.locked ? flow.unlock() : flow.lock())}>
          {home.locked ? copy.home.unlock : copy.home.lock}
        </button>
        <button type="button" onClick={() => void flow.replace()}>
          {copy.home.replace}
        </button>
      </fieldset>
      <h3>{copy.home.pending}</h3>
      <ul>{home.pendingTransactions.map(row)}</ul>
      <h3>{copy.home.settled}</h3>
      {home.settledTransactions.length === 0 ? (
        <p>{copy.home.noTransactions}</p>
      ) : (
        <ul>{home.settledTransactions.map(row)}</ul>
      )}
      {home.earlierCards.length > 0 && (
        <>
          <h3>{copy.home.earlierCards}</h3>
          <ul>
            {home.earlierCards.map((c) => (
              <li key={c.cardId}>
                {c.last4 ? fmt(copy.home.cardEnding, { last4: c.last4 }) : c.cardId}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}

function body(flow: CardFlow, state: CardState) {
  switch (state.step) {
    case "loading":
      return <p>{copy.loading}</p>
    case "apply":
      return <ApplyForm flow={flow} error={state.error} />
    case "submitting":
      return <p>{copy.apply.submitting}</p>
    case "review":
      return (
        <div data-testid="card-review">
          <h2>{copy.review.title}</h2>
          <p>{fmt(copy.review.body, { status: state.status })}</p>
          <button type="button" onClick={() => void flow.refresh()}>
            {copy.review.refresh}
          </button>
        </div>
      )
    case "declined":
      return (
        <div data-testid="card-declined">
          <h2>{copy.declined.title}</h2>
          <p>{fmt(copy.declined.body, { status: state.status })}</p>
        </div>
      )
    case "approved":
      return (
        <div data-testid="card-approved">
          <h2>{copy.approved.title}</h2>
          <p>{copy.approved.body}</p>
          <button type="button" onClick={() => void flow.issueCard()}>
            {copy.approved.issue}
          </button>
        </div>
      )
    case "issuing":
      return <p>{copy.issuing}</p>
    case "setup":
      return (
        <div data-testid="card-setup">
          <h2>{copy.setup.title}</h2>
          <ol>
            {SETUP_PHASES.map((phase) => (
              <li key={phase} aria-current={phase === state.phase ? "step" : undefined}>
                {copy.setup[phase]}
              </li>
            ))}
          </ol>
        </div>
      )
    case "home":
      return <Home flow={flow} home={state.home} busy={state.busy} notice={state.notice} />
    case "failed":
      return (
        <div data-testid="card-failed" role="alert">
          <h2>{copy.failed.title}</h2>
          <p>{fmt(copy.failed.body, { message: state.message })}</p>
          <button type="button" onClick={() => void flow.retry()}>
            {copy.failed.retry}
          </button>
        </div>
      )
  }
}

/** The card screen: it shows the state of the card flow. */
export function CardScreen({ flow }: { flow: CardFlow }) {
  const state = useStore(flow.state)
  return (
    <main className="ww-card" data-testid="card-screen">
      <h1>{copy.title}</h1>
      {body(flow, state)}
    </main>
  )
}
