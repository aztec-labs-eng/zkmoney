import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import { useEffect, useReducer, useState, useSyncExternalStore } from "react"
import { Button, Notice, NoteLine, Sheet, useHaptic } from "@obsidion/mobile-ds"
import { exactDollars, grouped, signed } from "../../logic/amount/amount"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { paymentFailed } from "../../logic/failure/failure"
import { fill } from "../../logic/fill/fill"
import { claimStep, type ClaimStep } from "../../logic/links/claimSheet"
import { claimOutcome } from "../../logic/outcome/outcome"
import { beatWords, type EnginePayment } from "../../logic/payment/payment"
import { elapsed } from "../../logic/time/time"
import { copy as failureCopy } from "../FailureMessage/FailureMessage.copy"
import { LinkSheetContent, type LinkSheetProps } from "../LinkSheetFrame/LinkSheetFrame"
import { PaymentOutcome } from "../PaymentOutcome/PaymentOutcome"
import { ReportAction } from "../ReportAction/ReportAction"
import { LinkReading, LinkRefused, LinkUnread, signedOutLink } from "../SignedOutLink/SignedOutLink"
import { copy } from "./ClaimSheet.copy"

/**
 * A received paylink's claim: what the page read of it, then Claim to the account signed in. Log in
 * comes first on a phone that remembers an account, and the browser claims it on one with none.
 */
export function ClaimSheet({
  engine,
  link,
  remembered,
  signingIn,
  choices,
  onLogIn,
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
  const amount = view?.amount && grouped(exactDollars(view.amount.atomic, view.amount.decimals))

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
    <Sheet onClose={onClose}>
      {step.kind === "failed" && amount && paymentFailed(step.failure, failureCopy) ? (
        // Paper's M6.1.
        <PaymentOutcome
          outcome={claimOutcome({ amount, from: view?.senderTag && `@${view.senderTag}` })}
          failure={step.failure}
          reports={engine.reports}
          onRetry={() => void claim()}
          announce={!!mine}
        />
      ) : (
        <LinkSheetContent
          title={amount ? signed(amount, "in") : copy.title}
          subtitle={view?.senderTag && fill(copy.from, { tag: view.senderTag })}
          note={view?.memo}
        >
          <Body
            step={step}
            amount={amount}
            remembered={remembered}
            now={now}
            signingIn={signingIn}
            choices={choices}
            openInBrowser={link.openInBrowser}
            reports={engine.reports}
            payment={payment}
            onClaim={() => void claim()}
            onReadAgain={() => void engine.request("readLinkAgain", { id: link.id })}
            onLogIn={onLogIn}
            onChoose={onChoose}
            onClose={onClose}
          />
        </LinkSheetContent>
      )}
    </Sheet>
  )
}

function Body({
  step,
  amount,
  remembered,
  now,
  signingIn,
  choices,
  openInBrowser,
  reports,
  payment,
  onClaim,
  onReadAgain,
  onLogIn,
  onChoose,
  onClose,
}: {
  step: ClaimStep
  amount: string | undefined
  remembered: string | undefined
  now: number
  signingIn: boolean
  choices: LinkSheetProps["choices"]
  openInBrowser: (() => void) | undefined
  reports: EngineClient["reports"]
  /** The account's payment, whose `phoneKey` names the phone's check in place of the passkey. */
  payment: EnginePayment | undefined
  onClaim(): void
  onReadAgain(): void
  onLogIn(): void
  onChoose: LinkSheetProps["onChoose"]
  onClose(): void
}) {
  const close = <Button buttonStyle="secondary" title={copy.close} onPress={onClose} />
  const claimTitle = amount ? fill(copy.claimAmount, { amount }) : copy.claim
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
          <Notice icon="hourglass" tone="warn" title={said.title} body={said.body} />
          {close}
        </>
      )
    }
    case "waiting":
      return (
        <>
          <Notice
            icon="clock"
            tone="warn"
            title={copy.waiting.title}
            body={fill(copy.waiting.body, { time: elapsed(step.opensAt - now) })}
          />
          <NoteLine icon="info" label={copy.waiting.reason} />
          <Button title={claimTitle} isDisabled onPress={onClaim} />
        </>
      )
    case "checking":
      return (
        <>
          <NoteLine icon="clock" label={copy.windowChecking} />
          <Button title={claimTitle} isDisabled onPress={onClaim} />
        </>
      )
    case "unread":
      return <LinkUnread {...copy.unread} retry={copy.readAgain} onRetry={onReadAgain} />
    case "ready":
      return (
        <>
          {step.waitsForLast && <NoteLine icon="clock" label={copy.beat.landing} />}
          <Button title={claimTitle} isDisabled={step.waitsForLast} onPress={onClaim} />
        </>
      )
    case "logIn":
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
      return <Notice icon="link" title={beatWords(copy.beat, step.beat, payment)} busy />
    case "failed":
      return (
        <>
          <Notice icon="alert" tone="bad" title={copy.failed.title} body={copy.failed.body}>
            <ReportAction failure={step.failure} title={copy.failed.title} reports={reports} />
          </Notice>
          <Button title={copy.failed.retry} onPress={onClaim} />
        </>
      )
  }
}
