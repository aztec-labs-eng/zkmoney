import type {
  EngineBalance,
  EngineFailure,
  EngineSavingsLine,
  SavingsMoveQuote,
} from "@obsidion/mobile-engine/protocol"
import { Fragment, useEffect, useState, useSyncExternalStore, type ReactNode } from "react"
import { AccessibilityInfo, Linking } from "react-native"
import {
  Button,
  CheckRow,
  DetailRows,
  Disc,
  haptic,
  NoteLine,
  Sheet,
  SheetHead,
  size,
  Text,
  usePalette,
  type DetailItem,
} from "@obsidion/mobile-ds"
import { useSavingsMoveQuote } from "../../hooks/useSavingsMoveQuote"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { failureTile, failureWords, loudest } from "../../logic/failure/failure"
import { fill, sentences } from "../../logic/fill/fill"
import { TERMS_URL } from "../../logic/legal/legal"
import { shownAmount } from "../../logic/pay/pay"
import { atNode, paymentSince, sheetBeat, type EnginePayment } from "../../logic/payment/payment"
import type { Sends } from "../../logic/payment/sends"
import {
  amountHead,
  availableText,
  doneRows,
  doneWords,
  feeNote,
  formOnVault,
  heldFigure,
  maxOffered,
  maxText,
  moveAsk,
  moveFailure,
  moveFailureWords,
  moveRequest,
  movingWords,
  offeredVault,
  problemWords,
  quoteSource,
  reviewable,
  reviewHead,
  reviewProblems,
  reviewRows,
  reviewTerms,
  shownQuote,
  sourceQuote,
  vaultChoices,
  type MoveDirection,
  type MoveForm,
  type MoveRow,
} from "../../logic/savings/savingsMove"
import { copy } from "../../logic/savings/savingsMove.copy"
import { AmountForm } from "../AmountForm/AmountForm"
import { FailureMessage, failureOption, type TileOption } from "../FailureMessage/FailureMessage"
import { copy as failureCopy } from "../FailureMessage/FailureMessage.copy"
import { Held, Wait } from "../PaySheet/PaySheet"
import { copy as payCopy } from "../PaySheet/PaySheet.copy"
import { VaultPicker } from "../VaultPicker/VaultPicker"

interface Props {
  engine: EngineClient
  direction: MoveDirection
  /** The figure it opens with, as Try again on the payment notice or a typed move gives it. */
  amount?: string
  /** The vault it opens on, as Try again gives it. Absent: the page picks it. */
  holding?: string
  /** Savings' vaults, whose rates the heads name and which the person picks from. */
  lines?: readonly EngineSavingsLine[]
  /** The wallet's balance, which the price reads with `lines`. */
  balance?: EngineBalance
  /** No account is open: a form has nothing to move from. */
  signedOut: boolean
  hidden: boolean
  /** iOS or Android ended the app's background time while the move ran. */
  paused: boolean
  sends: Sends
  onClose(): void
  /** The person confirmed the move, which the sheet now carries. */
  onConfirmed?(): void
}

/**
 * Add to Savings and Move to Wallet, after Paper's S2 and S3: the amount, priced by the page as it
 * changes, with the vault under it, which the person picks when the move can go through more than
 * one, then its review, with the vault's terms to accept on a move in, then the passkey, and the
 * move on its way. The move goes through the pay sheet's queue (`Sends`), so it waits for the last
 * payment and asks the passkey only with the app in front. A failure says whether money moved.
 */
export function SavingsMoveSheet({
  engine,
  direction,
  amount = "",
  holding: opening,
  lines,
  balance,
  signedOut,
  hidden,
  paused,
  sends,
  onClose,
  onConfirmed,
}: Props) {
  const demo = !!engine.demo
  const payment = useSyncExternalStore(engine.payment.subscribe, engine.payment.get)
  const sent = useSyncExternalStore(sends.subscribe, sends.get)
  const mine = sent?.request.method === "moveSavings" ? sent : undefined
  const went = mine?.step === "asked" ? mine : undefined
  const waitingSince = mine && !went ? mine.confirmedAt : undefined
  const { outcome, failure: refused } = went?.result ?? {}
  // A sheet shown again while its move runs opens on the review it was confirmed from.
  const resumed = mine?.request.method === "moveSavings" ? mine.request.params : undefined
  const [form, setForm] = useState<MoveForm>(() =>
    resumed ? { amount: resumed.amount, max: !!resumed.max } : { amount, max: false },
  )
  const [step, setStep] = useState<"amount" | "review">(mine ? "review" : "amount")
  /** The vault the person picked, else none: the page picks it until they do. */
  const [holding, setHolding] = useState(() => (resumed ? resumed.holding : opening))
  /** The vault whose terms the person ticked, which a quote for another vault leaves unticked. */
  const [acceptedFor, setAcceptedFor] = useState<string>()
  /** The price the person confirmed, which the passkey's words and the move on its way show. */
  const [reviewed, setReviewed] = useState<SavingsMoveQuote>()
  /** The move as this ask last saw it, kept should iOS end the page, which empties its Stores. */
  const [last, setLast] = useState<EnginePayment>()
  const ask = moveAsk(direction, form, holding)
  // From its confirm until the page replies, the move keeps the price its review showed.
  const quoted = useSavingsMoveQuote(
    engine,
    ask,
    quoteSource(balance, lines),
    !!mine && !went?.result,
  )
  const { quote } = quoted
  const offered = offeredVault(direction, holding, quote)
  // While the person types, a vault the page no longer offers gives way to the one it picks. Under
  // review, or once confirmed, the move keeps the vault its review named.
  useEffect(() => {
    if (mine || step !== "amount" || offered === holding) return
    setHolding(offered)
    setForm((was) => formOnVault(direction, was))
  }, [mine, step, offered, holding, direction])
  const shown = shownQuote(holding, quote, quoted.last)
  const priced = reviewed ?? shown
  // MAX names the figure it moves, which the field shows and the move carries.
  const maxFigure = form.max ? maxText(quote) : undefined
  useEffect(() => {
    if (maxFigure && maxFigure !== form.amount) setForm({ amount: maxFigure, max: true })
  }, [maxFigure, form.amount])
  const ours = went ? paymentSince(payment, went.at) : undefined
  useEffect(() => {
    if (ours) setLast(ours)
  }, [ours])
  const seen = ours ?? last
  const failure = went && moveFailure(refused, seen)
  // The page reads the price again after a refusal, so the review shows the new one.
  const { retry } = quoted
  useEffect(() => {
    if (refused) retry()
  }, [refused, retry])
  const working = !!went && !went.result && !went.carried
  const onItsWay = !!went && !failure && (outcome?.kind === "sent" || !!went.carried)
  /** The network had the move's burn before it failed, so its money may have moved. */
  const reached = !!seen && atNode(seen)
  // A form has nothing to move from.
  useEffect(() => {
    if (signedOut && !working && !onItsWay) onClose()
  }, [signedOut, working, onItsWay, onClose])

  const what = priced
    ? movingWords(priced, direction)
    : fill(copy.what[direction], { amount: shownAmount(form.amount) })
  // A close in the frame the move went finds it gone, and the passkey needs the sheet.
  const cancel = () => {
    if (sends.cancel()) onClose()
  }
  const back = () => {
    sends.clear()
    setStep("amount")
  }
  const request = quoted.fresh ? moveRequest(ask, quote, acceptedFor) : undefined
  const onConfirm = () => {
    if (!request) return
    setReviewed(quote)
    onConfirmed?.()
    sends.pay({ method: "moveSavings", params: request })
  }

  if (failure && reached) {
    return (
      <Sheet onClose={onClose}>
        <Unsure failure={failure} reports={engine.reports} onClose={onClose} />
      </Sheet>
    )
  }
  if (onItsWay && priced) {
    return (
      <Sheet onClose={onClose}>
        <OnItsWay quote={priced} direction={direction} onDone={onClose} />
      </Sheet>
    )
  }
  if (waitingSince !== undefined) {
    return (
      <Sheet onClose={cancel}>
        {mine?.step === "held" ? (
          <Held what={what} onSend={sends.sendAnyway} onCancel={cancel} />
        ) : (
          <Wait beat="landing" since={waitingSince} what={what} paused={false} demo={demo} />
        )}
      </Sheet>
    )
  }
  if (went && (working || onItsWay)) {
    return (
      <Sheet>
        <Wait
          beat={sheetBeat(ours)}
          since={ours?.since ?? went.at}
          what={what}
          paused={paused}
          demo={demo}
          payment={ours}
        />
        <NoteLine icon="info" label={copy.lands[direction]} />
      </Sheet>
    )
  }

  if (step === "review" && shown) {
    return (
      <Sheet onClose={onClose}>
        <Review
          direction={direction}
          quote={shown}
          lines={lines}
          accepted={!!shown.vault && acceptedFor === shown.vault.id}
          onAccept={(on) => setAcceptedFor(on ? shown.vault?.id : undefined)}
          onBack={back}
          onClose={onClose}
          ready={!!request}
          pricing={quoted.pricing}
          onConfirm={onConfirm}
        >
          {
            loudest<TileOption>([
              failure &&
                failureOption("failure", {
                  failure,
                  reports: engine.reports,
                  words: moveFailureWords(failure, {
                    direction,
                    reached: false,
                    general: fill(failureWords(failure, failureCopy), { tag: "" }),
                  }),
                  tone: failureTile(failure, failureCopy).tone,
                }),
              quoted.failure &&
                failureOption("unpriced", {
                  failure: quoted.failure,
                  reports: engine.reports,
                  onRetry: retry,
                }),
            ])?.node
          }
        </Review>
      </Sheet>
    )
  }

  const typed = form.max || ask.amount !== ""
  const closed = !!quote && quote.direction !== direction
  // The choices don't depend on the vault picked, so the last quote's stand while the next is read.
  const vaults = vaultChoices(direction, quote ?? quoted.last, lines)
  const vault = vaults.find(({ id }) => id === (holding ?? shown?.vault?.id))
  const pick = (id: string) => {
    setHolding(id)
    setForm((was) => formOnVault(direction, was))
  }
  const [problem] = quote?.problems ?? []
  const head = amountHead(direction, shown, lines)
  // What the source holds stays in view while a change of vault is priced: only the price waits.
  const source = sourceQuote(direction, holding, quote, quoted.last)
  const held = heldFigure(direction, holding, source, lines)
  const available = availableText(direction, held)
  const max = maxText(source)
  const note = feeNote(direction, form.max)
  return (
    <Sheet onClose={onClose}>
      <AmountForm
        title={head.title}
        subtitle={vault ? undefined : head.subtitle}
        onClose={onClose}
        amount={form.max && max ? max : form.amount}
        onAmount={(next) => setForm({ amount: next, max: false })}
        available={{
          text: hidden
            ? fill(copy.available[direction], { amount: payCopy.hidden })
            : available || fill(copy.available[direction], { amount: "…" }),
          label: hidden
            ? fill(copy.available[direction], { amount: payCopy.hiddenSpoken })
            : undefined,
        }}
        action={
          maxOffered(source, held)
            ? { label: copy.max, onPress: () => setForm({ amount: max ?? form.amount, max: true }) }
            : undefined
        }
        limit={
          closed
            ? copy.problem.closed
            : typed && problem
            ? problemWords(problem, direction)
            : undefined
        }
        submit={copy.review}
        ready={!closed && !quoted.pricing && reviewable(ask, quote)}
        busy={typed && quoted.pricing}
        onSubmit={() => setStep("review")}
      >
        {vault && <VaultPicker vaults={vaults} vault={vault} onPick={pick} />}
        {note && <NoteLine icon="info" label={note} />}
        {quoted.failure && (
          <FailureMessage failure={quoted.failure} reports={engine.reports} onRetry={retry} />
        )}
      </AmountForm>
    </Sheet>
  )
}

/** The review: the move with its figure, its rows, the vault's terms on a move in, and confirm. */
function Review({
  direction,
  quote,
  lines,
  accepted,
  onAccept,
  onBack,
  onClose,
  ready,
  pricing,
  onConfirm,
  children,
}: {
  direction: MoveDirection
  quote: SavingsMoveQuote
  lines?: readonly EngineSavingsLine[]
  accepted: boolean
  onAccept(accepted: boolean): void
  onBack(): void
  onClose(): void
  /** The move can go: priced with no problem, and its terms accepted on a move in. */
  ready: boolean
  /** The page is pricing the move again, so the button spins, still off, until the new price is in. */
  pricing: boolean
  onConfirm(): void
  /** What went wrong the last time it was confirmed. */
  children?: ReactNode
}) {
  const { title, subtitle } = reviewHead(direction, quote, lines)
  const terms = reviewTerms(direction, quote)
  return (
    <>
      <SheetHead title={title} subtitle={subtitle} onBack={onBack} onClose={onClose} />
      <Rows rows={reviewRows(quote, direction)} />
      {terms && <Terms {...terms} accepted={accepted} onAccept={onAccept} />}
      {reviewProblems(quote, direction).map((words) => (
        <Text key={words} variant="caption" tone="bad">
          {words}
        </Text>
      ))}
      {children}
      <Button
        title={copy.confirm[direction]}
        isDisabled={!ready}
        busy={pricing}
        onPress={onConfirm}
      />
    </>
  )
}

/** A move's rows, with what lands in the credit color. */
function Rows({ rows }: { rows: readonly MoveRow[] }) {
  const items = rows.map(
    ({ label, value, credit }): DetailItem =>
      credit
        ? {
            label,
            value: (
              <Text variant="bodyMed" tone="good" align="right">
                {value}
              </Text>
            ),
            spoken: value,
          }
        : { label, value },
  )
  return <DetailRows rows={items} />
}

/** The box that accepts zk.money's terms and the vault provider's, each document a link. */
function Terms({
  provider,
  links,
  accepted,
  onAccept,
}: NonNullable<NonNullable<SavingsMoveQuote["vault"]>["terms"]> & {
  accepted: boolean
  onAccept(accepted: boolean): void
}) {
  return (
    <CheckRow checked={accepted} onChange={onAccept} label={fill(copy.terms.spoken, { provider })}>
      {copy.terms.lead}
      <Link url={TERMS_URL}>{copy.terms.ours}</Link>
      {fill(copy.terms.provider, { provider })}
      {links.map(({ label, url }, i) => (
        <Fragment key={url}>
          {i === 0 ? "" : i === links.length - 1 ? copy.terms.and : ", "}
          <Link url={url}>{label}</Link>
        </Fragment>
      ))}
      {copy.terms.end}
    </CheckRow>
  )
}

/** A document inside the terms' words, which opens in the browser. */
function Link({ url, children }: { url: string; children: string }) {
  const { color } = usePalette()
  return (
    <Text
      accessibilityRole="link"
      style={{ color: color.action, textDecorationLine: "underline" }}
      onPress={() => void Linking.openURL(url)}
    >
      {children}
    </Text>
  )
}

/** The move passed its passkey and is on its way: what left, and what lands. */
function OnItsWay({
  quote,
  direction,
  onDone,
}: {
  quote: SavingsMoveQuote
  direction: MoveDirection
  onDone(): void
}) {
  const { title, body } = doneWords(quote, direction)
  // VoiceOver's focus was on the wait, which is gone.
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(sentences(title, body))
    haptic("success")
  }, [title, body])
  return (
    <>
      <SheetHead
        mark={<Disc icon="check" tone="good" size={size.waitMark} />}
        title={title}
        subtitle={body}
        onClose={onDone}
      />
      <Rows rows={doneRows(quote, direction)} />
      <Button title={copy.done.button} onPress={onDone} />
    </>
  )
}

/**
 * The move failed after the network had its burn, so its money may have moved: Activity shows
 * where it went. The sheet offers no Try again, which could move the money twice.
 */
function Unsure({
  failure,
  reports,
  onClose,
}: {
  failure: EngineFailure
  reports: EngineClient["reports"]
  onClose(): void
}) {
  const { title, body } = copy.failure.reached
  useEffect(() => {
    haptic("failure")
  }, [])
  return (
    <>
      <SheetHead
        mark={<Disc icon="alert" tone="warn" size={size.waitMark} />}
        title={title}
        onClose={onClose}
      />
      <FailureMessage failure={failure} reports={reports} words={body} tone="warn" />
      <Button title={copy.done.button} onPress={onClose} />
    </>
  )
}
