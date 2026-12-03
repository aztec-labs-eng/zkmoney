import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import { useEffect, useReducer, useState, useSyncExternalStore } from "react"
import { StyleSheet, View } from "react-native"
import {
  Button,
  Disc,
  Notice,
  NoteLine,
  Sheet,
  SheetHead,
  size,
  space,
  Text,
} from "@obsidion/mobile-ds"
import { exactDollars } from "../../logic/amount/amount"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { fill } from "../../logic/fill/fill"
import { claimStep, type ClaimStep } from "../../logic/links/claimSheet"
import { onWallet, paymentSince } from "../../logic/payment/payment"
import type { ClaimRequest } from "../../logic/links/links"
import { elapsed } from "../../logic/time/time"
import { ReportAction } from "../ReportAction/ReportAction"
import { copy } from "./ClaimSheet.copy"

interface Props {
  engine: EngineClient
  /** The paylink the sheet shows, by the page's id. */
  request: ClaimRequest
  /** The @tag of the account the phone remembers, which Log in opens. */
  remembered?: string
  /** A sign-in runs. */
  signingIn: boolean
  onLogIn(): void
  onClose(): void
  /** Wallet carries the claim from the passkey's answer on, as it does a send, so the sheet goes. */
  onWallet(): void
}

/**
 * A received paylink's claim: what the page read of it, then Claim to the account signed in. Log in
 * comes first on a phone that remembers an account, and the browser claims it on one with none.
 */
export function ClaimSheet({
  engine,
  request,
  remembered,
  signingIn,
  onLogIn,
  onClose,
  onWallet: toWallet,
}: Props) {
  const claims = engine.store("linkClaim")
  const read = useSyncExternalStore(claims.subscribe, claims.get)
  const view = read?.id === request.id ? read : undefined
  const payment = useSyncExternalStore(engine.payment.subscribe, engine.payment.get)
  /** The sheet's last Claim, for the link it asked about: a reply for another link changes nothing. */
  const [asked, setAsked] = useState<{
    id: string
    asking: boolean
    at: number
    refusal?: EngineFailure
  }>()
  const mine = asked?.id === request.id ? asked : undefined
  const [now, tick] = useReducer(() => Date.now(), Date.now())
  const step = claimStep(view, {
    payment,
    remembered: !!remembered,
    asking: !!mine?.asking,
    ...(mine?.refusal && { refusal: mine.refusal }),
  })
  // Only the payment this sheet's Claim began: an earlier claim's can still be the page's last.
  const ours = mine && paymentSince(payment, mine.at)
  const carried =
    view?.claim?.state === "running" && ours?.kind === "claimPaylink" && onWallet(ours)
  useEffect(() => {
    if (carried) toWallet()
  }, [carried, toWallet])
  const waiting = step.kind === "waiting"
  useEffect(() => {
    if (!waiting) return
    tick()
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [waiting])
  const amount = view?.amount && exactDollars(view.amount.atomic, view.amount.decimals)

  const claim = async () => {
    const { id } = request
    const at = Date.now()
    setAsked({ id, asking: true, at })
    const reply = await engine.requestSigned("claimPaylink", { id })
    setAsked((now) =>
      now?.id === id
        ? { id, asking: false, at, ...(!reply.ok && { refusal: reply.failure }) }
        : now,
    )
  }

  return (
    <Sheet onClose={onClose}>
      <SheetHead
        title={amount ?? copy.title}
        subtitle={view?.senderTag && fill(copy.from, { tag: view.senderTag })}
        mark={<Disc icon="link" size={size.optionMark} />}
        onClose={onClose}
      />
      {view?.memo && (
        <NoteLine
          icon="chat-bubble"
          label={fill(copy.note, { note: view.memo })}
          spoken={view.memo}
          tile
        />
      )}
      <View style={styles.body}>
        <Body
          step={step}
          amount={amount}
          tag={view?.senderTag}
          remembered={remembered}
          now={now}
          signingIn={signingIn}
          openInBrowser={request.openInBrowser}
          reports={engine.reports}
          onClaim={() => void claim()}
          onReadAgain={() => void engine.request("readLinkAgain", { id: request.id })}
          onLogIn={onLogIn}
          onClose={onClose}
        />
      </View>
    </Sheet>
  )
}

function Body({
  step,
  amount,
  tag,
  remembered,
  now,
  signingIn,
  openInBrowser,
  reports,
  onClaim,
  onReadAgain,
  onLogIn,
  onClose,
}: {
  step: ClaimStep
  amount: string | undefined
  tag: string | undefined
  remembered: string | undefined
  now: number
  signingIn: boolean
  openInBrowser: (() => void) | undefined
  reports: EngineClient["reports"]
  onClaim(): void
  onReadAgain(): void
  onLogIn(): void
  onClose(): void
}) {
  const close = <Button buttonStyle="secondary" title={copy.close} onPress={onClose} />
  const claimTitle = amount ? fill(copy.claimAmount, { amount }) : copy.claim
  switch (step.kind) {
    case "reading":
      return <Notice icon="link" title={copy.reading} busy />
    case "refused": {
      const said = copy[step.reason]
      return (
        <>
          <Notice icon="alert" tone="bad" title={said.title} body={said.body} />
          {close}
        </>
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
    case "logIn":
      return (
        <>
          <Text tone="secondary" align="center">
            {fill(copy.logIn.body, { tag: remembered ?? "" })}
          </Text>
          <Button title={copy.logIn.button} busy={signingIn} onPress={onLogIn} />
        </>
      )
    case "noAccount":
      return openInBrowser ? (
        <>
          <Text tone="secondary" align="center">
            {copy.noAccount.body}
          </Text>
          <Button icon="share-box" title={copy.noAccount.button} onPress={openInBrowser} />
        </>
      ) : (
        <Text tone="secondary" align="center">
          {copy.noAccount.noBrowser}
        </Text>
      )
    case "claiming":
      return <Notice icon="link" title={copy.beat[step.beat]} busy />
    case "received":
      return (
        <>
          <Notice
            icon="check"
            tone="brand"
            title={copy.received.title}
            body={fill(tag ? copy.received.body : copy.received.bodyNoTag, {
              amount: amount ?? "",
              tag: tag ?? "",
            })}
          />
          <Button title={copy.received.done} onPress={onClose} />
        </>
      )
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

const styles = StyleSheet.create({
  body: { gap: space[16] },
})
