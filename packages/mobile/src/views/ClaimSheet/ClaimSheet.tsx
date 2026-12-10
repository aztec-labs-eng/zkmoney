import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import { useEffect, useReducer, useState, useSyncExternalStore } from "react"
import { Button, Notice, NoteLine, useHaptic } from "@obsidion/mobile-ds"
import { exactDollars, signed } from "../../logic/amount/amount"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { fill } from "../../logic/fill/fill"
import { claimStep, type ClaimStep } from "../../logic/links/claimSheet"
import type { LinkSignUpOffer } from "../../logic/signUp/signUp"
import { elapsed } from "../../logic/time/time"
import { LinkSheetFrame, type LinkSheetProps } from "../LinkSheetFrame/LinkSheetFrame"
import { ReportAction } from "../ReportAction/ReportAction"
import { LinkReading, LinkRefused, signedOutLink } from "../SignedOutLink/SignedOutLink"
import { copy } from "./ClaimSheet.copy"

/**
 * A received paylink's claim: what the page read of it, then Claim to the account signed in. Log in
 * comes first on a phone that remembers an account, and Create account on one with none.
 */
export function ClaimSheet({
  engine,
  link,
  remembered,
  signingIn,
  onLogIn,
  onSignUp,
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
  // A failed Claim, once for each tap. A closed passkey sheet is no failure, and Wallet's card plays
  // a claim's success.
  const outcome = step.kind === "failed" ? "failure" : undefined
  useHaptic(mine && outcome && `${outcome}:${mine.at}`, outcome)
  useEffect(() => {
    if (!waiting) return
    tick()
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [waiting])
  const amount = view?.amount && exactDollars(view.amount.atomic, view.amount.decimals)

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

  return (
    <LinkSheetFrame
      title={amount ? signed(amount, "in") : copy.title}
      subtitle={view?.senderTag && fill(copy.from, { tag: view.senderTag })}
      note={view?.memo}
      onClose={onClose}
    >
      <Body
        step={step}
        amount={amount}
        remembered={remembered}
        now={now}
        signingIn={signingIn}
        openInBrowser={link.openInBrowser}
        reports={engine.reports}
        onClaim={() => void claim()}
        onReadAgain={() => void engine.request("readLinkAgain", { id: link.id })}
        onLogIn={onLogIn}
        onSignUp={onSignUp}
        onClose={onClose}
      />
    </LinkSheetFrame>
  )
}

function Body({
  step,
  amount,
  remembered,
  now,
  signingIn,
  openInBrowser,
  reports,
  onClaim,
  onReadAgain,
  onLogIn,
  onSignUp,
  onClose,
}: {
  step: ClaimStep
  amount: string | undefined
  remembered: string | undefined
  now: number
  signingIn: boolean
  openInBrowser: (() => void) | undefined
  reports: EngineClient["reports"]
  onClaim(): void
  onReadAgain(): void
  onLogIn(): void
  onSignUp: ((offer: LinkSignUpOffer) => void) | undefined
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
        <LinkRefused title={said.title} body={said.body} close={copy.close} onClose={onClose} />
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
      return (
        <>
          <NoteLine icon="info" label={copy.windowUnread} />
          <Button title={copy.readAgain} onPress={onReadAgain} />
        </>
      )
    case "ready":
      return (
        <>
          {step.waitsForLast && <NoteLine icon="clock" label={copy.beat.landing} />}
          <Button title={claimTitle} isDisabled={step.waitsForLast} onPress={onClaim} />
        </>
      )
    case "signUp":
      return (
        <>
          <NoteLine
            icon="info"
            label={step.offer === "none" ? copy.signUp.claimAfter : copy.signUp.body}
          />
          {step.receive && (
            <NoteLine
              icon="clock"
              label={fill(copy.signUp.receive, {
                amount: exactDollars(step.receive.atomic, step.receive.decimals),
              })}
            />
          )}
          <Button
            title={copy.signUp.button}
            isDisabled={!onSignUp}
            onPress={() => onSignUp?.(step.offer)}
          />
        </>
      )
    case "signUpUnread":
      return (
        <>
          <NoteLine icon="info" label={copy.signUp.unread} />
          <Button title={copy.readAgain} onPress={onReadAgain} />
        </>
      )
    case "logIn":
    case "noAccount":
      return signedOutLink({
        step,
        copy,
        remembered: remembered ?? "",
        signingIn,
        openInBrowser,
        onLogIn,
      })
    case "claiming":
      return <Notice icon="link" title={copy.beat[step.beat]} busy />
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
