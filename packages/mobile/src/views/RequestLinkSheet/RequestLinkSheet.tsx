import type { RequestProblem } from "@obsidion/mobile-engine/protocol"
import { StyleSheet, View } from "react-native"
import { useSyncExternalStore } from "react"
import {
  Button,
  Disc,
  NoteLine,
  Notice,
  Sheet,
  SheetHead,
  size,
  space,
  Text,
} from "@obsidion/mobile-ds"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { fill } from "../../logic/fill/fill"
import type { ShownLink } from "../../logic/links/links"
import { requestStep, type RequestStep } from "../../logic/links/requestSheet"
import { shownAmount } from "../../logic/pay/pay"
import type { PaidRequest } from "../PaySheet/PaySheet"
import { copy } from "./RequestLinkSheet.copy"

interface Props {
  engine: EngineClient
  /** The request link the sheet shows, by the page's id. */
  link: ShownLink
  /** The @tag of the account the phone remembers, which Log in opens. */
  remembered?: string
  /** A sign-in runs. */
  signingIn: boolean
  onLogIn(): void
  /** Opens the pay sheet on the requester's @tag, for the request. */
  onSend(tag: string, request: PaidRequest): void
  onClose(): void
}

/**
 * A request link: who asks, for how much and why, once the page read it, then the web's checks of
 * it. Send opens the pay sheet on a request that passes them (docs/mobile/README.md, "Paying a
 * request link"). Log in comes first on a phone that remembers an account, and the browser pays it
 * on one with none.
 */
export function RequestLinkSheet({
  engine,
  link,
  remembered,
  signingIn,
  onLogIn,
  onSend,
  onClose,
}: Props) {
  const requests = engine.store("linkRequest")
  const read = useSyncExternalStore(requests.subscribe, requests.get)
  const view = read?.id === link.id ? read : undefined
  const step = requestStep(view, { remembered: !!remembered })
  const amount = view?.amount ? shownAmount(view.amount) : undefined
  const tag = view?.tag

  return (
    <Sheet onClose={onClose}>
      <SheetHead
        title={amount ?? (tag ? copy.anyAmount : copy.title)}
        subtitle={tag && fill(copy.to, { tag })}
        mark={<Disc icon="link" size={size.optionMark} />}
        onClose={onClose}
      />
      {view?.note && (
        <NoteLine
          icon="chat-bubble"
          label={fill(copy.note, { note: view.note })}
          spoken={view.note}
          tile
        />
      )}
      <View style={styles.body}>
        <Body
          step={step}
          amount={amount}
          tag={tag ?? ""}
          remembered={remembered ?? ""}
          signingIn={signingIn}
          openInBrowser={link.openInBrowser}
          onSend={onSend}
          onReadAgain={() => void engine.request("readLinkAgain", { id: link.id })}
          onLogIn={onLogIn}
          onClose={onClose}
        />
      </View>
    </Sheet>
  )
}

/** A refused request the web's pay page words as one that ran out, rather than a wrong one. */
const lapsed = (problem: RequestProblem) => problem === "expired" || problem === "notUpgraded"

function Body({
  step,
  amount,
  tag,
  remembered,
  signingIn,
  openInBrowser,
  onSend,
  onReadAgain,
  onLogIn,
  onClose,
}: {
  step: RequestStep
  amount: string | undefined
  tag: string
  remembered: string
  signingIn: boolean
  openInBrowser: (() => void) | undefined
  onSend(tag: string, request: PaidRequest): void
  onReadAgain(): void
  onLogIn(): void
  onClose(): void
}) {
  const close = <Button buttonStyle="secondary" title={copy.close} onPress={onClose} />
  switch (step.kind) {
    case "reading":
      return <Notice icon="link" title={copy.reading} busy />
    case "refused":
      return (
        <>
          <Notice
            icon="alert"
            tone="bad"
            title={copy.unreadable.title}
            body={copy.unreadable.body}
          />
          {close}
        </>
      )
    case "problem":
      return (
        <>
          <Notice
            icon={lapsed(step.problem) ? "hourglass" : "alert"}
            tone={lapsed(step.problem) ? "warn" : "bad"}
            title={copy.problem}
            body={fill(copy.problems[step.problem], { tag })}
          />
          {close}
        </>
      )
    case "failed":
      return (
        <>
          <Notice icon="alert" tone="bad" title={copy.failed.title} body={copy.failed.body} />
          <Button title={copy.failed.retry} onPress={onReadAgain} />
        </>
      )
    case "logIn":
      return (
        <>
          <Text tone="secondary" align="center">
            {fill(copy.logIn.body, { tag: remembered })}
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
    case "own":
      return (
        <>
          <Notice icon="info" title={copy.own.title} body={copy.own.body} />
          {close}
        </>
      )
    case "ready":
      return (
        <Button
          title={amount ? fill(copy.sendAmount, { amount }) : copy.send}
          onPress={() => onSend(step.tag, step.request)}
        />
      )
  }
}

const styles = StyleSheet.create({
  body: { gap: space[16] },
})
