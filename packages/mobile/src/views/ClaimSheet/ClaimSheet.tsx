import type { EngineFailure, LinkAmount, LinkSplit } from "@obsidion/mobile-engine/protocol"
import { useEffect, useReducer, useState, useSyncExternalStore } from "react"
import {
  Button,
  DetailRows,
  Notice,
  NoteLine,
  Sheet,
  useHaptic,
  type DetailItem,
} from "@obsidion/mobile-ds"
import { exactDollars, grouped, signed } from "../../logic/amount/amount"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { paymentFailed } from "../../logic/failure/failure"
import { fill } from "../../logic/fill/fill"
import { claimStep, type ClaimStep, type LinkSignUpStep } from "../../logic/links/claimSheet"
import { claimOutcome } from "../../logic/outcome/outcome"
import { beatWords, type EnginePayment } from "../../logic/payment/payment"
import { elapsed } from "../../logic/time/time"
import { Debug, DebugTrace, FailureMessage } from "../FailureMessage/FailureMessage"
import { copy as failureCopy } from "../FailureMessage/FailureMessage.copy"
import { LinkSheetContent, type LinkSheetProps } from "../LinkSheetFrame/LinkSheetFrame"
import { PaymentOutcome } from "../PaymentOutcome/PaymentOutcome"
import { ReportAction } from "../ReportAction/ReportAction"
import { SignUpSteps } from "../SignUpSteps/SignUpSteps"
import { LinkReading, LinkRefused, LinkUnread, signedOutLink } from "../SignedOutLink/SignedOutLink"
import { copy } from "./ClaimSheet.copy"

/**
 * A received paylink's claim: what the page read of it, then Claim to the account signed in. Log in
 * comes first on a phone that remembers an account, and Create account on one with none.
 */
export function ClaimSheet({
  engine,
  link,
  remembered,
  rememberedKey,
  signingIn,
  logInFailure,
  choices,
  onLogIn,
  onSignUp,
  review,
  onChoose,
  onClose,
}: LinkSheetProps) {
  const claims = engine.store("linkClaim")
  const read = useSyncExternalStore(claims.subscribe, claims.get)
  const view = read?.id === link.id ? read : undefined
  const payment = useSyncExternalStore(engine.payment.subscribe, engine.payment.get)
  /** The sheet's last Claim, for the link it asked about: a reply for another link changes nothing. */
  const [asked, setAsked] = useState<{
    id: string
    /** When the person tapped Claim, so each Claim's outcome plays its haptic once. */
    at: number
    asking: boolean
    refusal?: EngineFailure
  }>()
  const mine = asked?.id === link.id ? asked : undefined
  const [now, tick] = useReducer(() => Date.now(), Date.now())
  const step = claimStep(view, {
    payment,
    remembered: !!remembered,
    ...(rememberedKey && { rememberedKey }),
    asking: !!mine?.asking,
    ...(mine?.refusal && { refusal: mine.refusal }),
  })
  const waiting = step.kind === "waiting"
  // A failed Claim, once for each tap. A closed passkey sheet is no failure, and the payment notice
  // plays a claim's success.
  const outcome = step.kind === "failed" ? "failure" : undefined
  useHaptic(mine && outcome && `${outcome}:${mine.at}`, outcome)
  useEffect(() => {
    if (!waiting) return
    tick()
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [waiting])
  const amount = view?.amount && dollars(view.amount)
  const reviewing = review?.id === link.id && !closedStep(step) ? review : undefined
  // A paylink that pays for the account leaves what its split says once the @tag and the network
  // are paid: the sheet's amount and its Claim say that, not the whole paylink.
  const split = reviewing?.split
  // Once the account's own claim landed, what the account got, which the split only estimated.
  const landed = step.kind === "claimed" ? step.received : undefined
  const received = landed ? dollars(landed) : split ? dollars(split.balance) : amount
  // Paper's M6.1: a claim that went and failed shows its outcome.
  const unclaimed =
    step.kind === "failed" && amount && paymentFailed(step.failure, failureCopy)
      ? { amount, failure: step.failure }
      : undefined

  const claim = async () => {
    const { id } = link
    const at = Date.now()
    setAsked({ id, at, asking: true })
    const reply = await engine.requestSigned("claimPaylink", { id })
    setAsked((now) =>
      now?.id === id
        ? { id, at: now.at, asking: false, ...(!reply.ok && { refusal: reply.failure }) }
        : now,
    )
  }

  // One Sheet for every step: iOS can't present another while the one on screen goes.
  return (
    // The outcome has no close button, so its sheet closes by a swipe.
    <Sheet onClose={unclaimed ? onClose : undefined}>
      {unclaimed ? (
        // Paper's M6.1.
        <PaymentOutcome
          outcome={claimOutcome({
            amount: unclaimed.amount,
            from: view?.senderTag && `@${view.senderTag}`,
          })}
          failure={unclaimed.failure}
          reports={engine.reports}
          engine={engine}
          onRetry={() => void claim()}
          announce={!!mine}
        />
      ) : (
        <LinkSheetContent
          title={received ? signed(received, "in") : copy.title}
          subtitle={view?.senderTag && fill(copy.from, { tag: view.senderTag })}
          note={view?.memo}
          onClose={onClose}
        >
          {reviewing && <SignUpSteps step={3} />}
          {split && step.kind !== "claimed" && <DetailRows rows={splitRows(split, amount)} />}
          <Body
            step={step}
            amount={received}
            tag={reviewing?.tag}
            sender={view?.senderTag}
            remembered={remembered}
            now={now}
            signingIn={signingIn}
            logInFailure={logInFailure}
            choices={choices}
            openInBrowser={link.openInBrowser}
            reports={engine.reports}
            engine={engine}
            payment={payment}
            onClaim={() => void claim()}
            onReadAgain={() => void engine.request("readLinkAgain", { id: link.id })}
            onLogIn={onLogIn}
            onChoose={onChoose}
            onSignUp={onSignUp}
            onClose={onClose}
          />
        </LinkSheetContent>
      )}
    </Sheet>
  )
}

const dollars = (a: LinkAmount) => grouped(exactDollars(a.atomic, a.decimals))

/** A step that leaves nothing to claim: the review's split no longer applies. */
const closedStep = (step: ClaimStep) =>
  step.kind === "taken" || step.kind === "gone" || step.kind === "refused"

/**
 * Step three's rows, as the web's review shows them: the paylink's whole `amount`, the @tag's price,
 * the network fee and the balance they leave.
 */
function splitRows({ tag, network, balance }: LinkSplit, amount: string | undefined): DetailItem[] {
  return [
    ...(amount ? [[copy.review.paylink, signed(amount, "in")] satisfies DetailItem] : []),
    [copy.review.tag, BigInt(tag.atomic) === 0n ? copy.review.free : signed(dollars(tag), "out")],
    [copy.review.network, signed(dollars(network), "out")],
    [copy.review.balance, dollars(balance)],
  ]
}

/**
 * Create account from the paylink: how the link pays for the @tag, the balance after, and the
 * button. Beside Log in on a phone that remembers an account, it is the secondary action.
 */
function SignUpOffer({
  step,
  onSignUp,
  buttonStyle,
}: {
  step: LinkSignUpStep
  onSignUp: LinkSheetProps["onSignUp"]
  buttonStyle?: "secondary"
}) {
  return (
    <>
      <NoteLine
        center
        icon="info"
        label={step.offer === "none" ? copy.signUp.claimAfter : copy.signUp[step.offer]}
      />
      {step.split && (
        <NoteLine
          center
          icon="check"
          label={fill(copy.signUp.receive, {
            amount: dollars(step.split.balance),
          })}
        />
      )}
      {step.why === "noVoucher" && <NoteLine center icon="info" label={copy.signUp.noVoucher} />}
      <Debug text={`sign-up: ${step.offer}${step.why ? ` (${step.why})` : ""}`} />
      <Button
        {...(buttonStyle && { buttonStyle })}
        title={copy.signUp.button}
        isDisabled={!onSignUp}
        onPress={() => onSignUp?.(step.offer, step.split, step.chosenSplit)}
      />
    </>
  )
}

function Body({
  step,
  amount,
  tag,
  sender,
  remembered,
  now,
  signingIn,
  logInFailure,
  choices,
  openInBrowser,
  reports,
  engine,
  payment,
  onClaim,
  onReadAgain,
  onLogIn,
  onSignUp,
  onChoose,
  onClose,
}: {
  step: ClaimStep
  amount: string | undefined
  /** The @tag of the account a sign-up from this paylink opened: Claim names it. */
  tag: string | undefined
  /** Who sent the paylink, without the @. */
  sender: string | undefined
  remembered: string | undefined
  now: number
  signingIn: boolean
  logInFailure: EngineFailure | undefined
  choices: LinkSheetProps["choices"]
  openInBrowser: (() => void) | undefined
  reports: EngineClient["reports"]
  /** Copies a failure's trace on a development build. */
  engine: Pick<EngineClient, "request">
  /** The account's payment, whose `phoneKey` names the phone's check in place of the passkey. */
  payment: EnginePayment | undefined
  onClaim(): void
  onReadAgain(): void
  onLogIn(): void
  onSignUp: LinkSheetProps["onSignUp"]
  onChoose: LinkSheetProps["onChoose"]
  onClose(): void
}) {
  const close = <Button buttonStyle="secondary" title={copy.close} onPress={onClose} />
  const claimTitle =
    amount && tag
      ? fill(copy.review.claim, { tag, amount })
      : amount
      ? fill(copy.claimAmount, { amount })
      : copy.claim
  switch (step.kind) {
    case "reading":
      return <LinkReading title={copy.reading} />
    case "refused": {
      const said = copy[step.reason]
      return (
        <LinkRefused
          title={said.title}
          body={said.body}
          tone={step.reason === "unreadable" ? "neutral" : "bad"}
          close={copy.close}
          onClose={onClose}
        />
      )
    }
    case "taken":
    case "gone": {
      const said = step.kind === "taken" ? copy.taken : copy[step.reason]
      return (
        <>
          <Notice center icon="hourglass" tone="warn" title={said.title} body={said.body} />
          {close}
        </>
      )
    }
    case "waiting":
      return (
        <>
          <Notice
            center
            icon="clock"
            tone="warn"
            title={copy.waiting.title}
            body={fill(copy.waiting.body, { time: elapsed(step.opensAt - now) })}
          />
          <NoteLine center icon="info" label={copy.waiting.reason} />
          <Button title={claimTitle} isDisabled onPress={onClaim} />
        </>
      )
    case "checking":
      return (
        <>
          <NoteLine center icon="clock" label={copy.windowChecking} />
          <Button title={claimTitle} isDisabled onPress={onClaim} />
        </>
      )
    case "unread":
      return <LinkUnread {...copy.unread} retry={copy.readAgain} onRetry={onReadAgain} />
    case "ready":
      return (
        <>
          {step.waitsForLast && <NoteLine center icon="clock" label={copy.beat.landing} />}
          <Button title={claimTitle} isDisabled={step.waitsForLast} onPress={onClaim} />
        </>
      )
    case "signUp":
      return (
        <>
          <SignUpOffer step={step} onSignUp={onSignUp} />
          <Button
            buttonStyle="secondary"
            title={copy.logIn.button}
            busy={signingIn}
            onPress={onLogIn}
          />
        </>
      )
    case "resume":
      return (
        <>
          <NoteLine center icon="info" label={copy.resume} />
          <Button
            title={copy.logIn.button}
            busy={signingIn}
            onPress={() => onChoose(step.credentialId)}
          />
          {logInFailure && !signingIn && (
            <FailureMessage failure={logInFailure} reports={reports} />
          )}
        </>
      )
    case "logIn":
      return (
        <>
          {signedOutLink({
            step,
            copy,
            remembered: remembered ?? "",
            signingIn,
            choices,
            openInBrowser,
            onLogIn,
            onChoose,
          })}
          {step.signUp && (
            <SignUpOffer step={step.signUp} onSignUp={onSignUp} buttonStyle="secondary" />
          )}
        </>
      )
    case "noAccount":
      return signedOutLink({
        step,
        copy,
        remembered: remembered ?? "",
        signingIn,
        choices,
        openInBrowser,
        onLogIn,
        onChoose,
      })
    case "claiming":
      return <Notice center icon="link" title={beatWords(copy.beat, step.beat, payment)} busy />
    case "autoClaiming":
      return <Notice center icon="link" title={copy.claiming} busy />
    case "claimed": {
      const { claimed } = copy
      const title = !amount
        ? claimed.title
        : sender
        ? fill(claimed.received, { amount, tag: sender })
        : fill(claimed.receivedNoTag, { amount })
      return (
        <>
          <Notice
            center
            icon="check"
            tone="brand"
            // The @tag registers on: Wallet holds every action until it has.
            busy={!!step.registering}
            title={step.received ? title : claimed.title}
            {...(step.registering && {
              body: fill(claimed.registering, { tag: step.registering }),
            })}
          />
          {close}
        </>
      )
    }
    case "failed": {
      const unregistered = step.failure.code === "registration.pending"
      return (
        <>
          <Notice
            center
            icon="alert"
            tone="bad"
            title={unregistered ? copy.unregistered.title : copy.failed.title}
            body={unregistered ? copy.unregistered.body : copy.failed.body}
          >
            <DebugTrace failure={step.failure} engine={engine} />
            <ReportAction failure={step.failure} title={copy.failed.title} reports={reports} />
          </Notice>
          <Button title={copy.failed.retry} onPress={onClaim} />
        </>
      )
    }
  }
}
