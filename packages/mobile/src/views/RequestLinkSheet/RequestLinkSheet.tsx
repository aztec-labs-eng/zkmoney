import type { RequestProblem } from "@obsidion/mobile-engine/protocol"
import { useSyncExternalStore } from "react"
import { Share } from "react-native"
import { Button, Notice } from "@obsidion/mobile-ds"
import landing from "@obsidion/wallet-features/requests/RequestLandingScreen/RequestLandingScreen.copy"
import { fill } from "../../logic/fill/fill"
import { requestStep, type RequestStep } from "../../logic/links/requestSheet"
import { shownAmount } from "../../logic/pay/pay"
import { LinkSheetFrame, type LinkSheetProps } from "../LinkSheetFrame/LinkSheetFrame"
import type { PaidRequest } from "../PaySheet/PaySheet"
import { LinkReading, LinkRefused, SignedOutLink } from "../SignedOutLink/SignedOutLink"
import { copy } from "./RequestLinkSheet.copy"

/** The pay page's words for each problem, but where the app keeps its own. */
const problems: Record<RequestProblem, string> = { ...landing.problems, ...copy.problems }

/** The sheet's words for a phone with no account signed in. */
const signedOut = {
  logIn: { ...copy.logIn, button: landing.logIn },
  noAccount: copy.noAccount,
}

/**
 * Opens the phone's share sheet on the account's own request link. Android shares the message and
 * drops a url, so the link is the message, under the pay page's share title.
 */
async function shareOwn(link: string, tag: string) {
  try {
    await Share.share({ title: fill(landing.shareTitle, { tag }), message: link })
  } catch {
    // The sheet could not open: the link is still the one the person opened.
  }
}

interface Props extends LinkSheetProps {
  /** Opens the pay sheet on the requester's @tag, for the request. */
  onSend(tag: string, request: PaidRequest): void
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
    <LinkSheetFrame
      title={amount ?? (tag ? landing.anyAmount : landing.title)}
      subtitle={tag && fill(landing.payTag, { tag })}
      note={view?.note}
      onClose={onClose}
    >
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
    </LinkSheetFrame>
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
      return <LinkReading title={copy.reading} />
    case "refused":
      return (
        <LinkRefused
          title={landing.unreadable}
          body={copy.unreadable}
          close={copy.close}
          onClose={onClose}
        />
      )
    case "problem":
      return (
        <>
          <Notice
            icon={lapsed(step.problem) ? "hourglass" : "alert"}
            tone={lapsed(step.problem) ? "warn" : "bad"}
            title={copy.problem}
            body={fill(problems[step.problem], { tag })}
          />
          {close}
        </>
      )
    case "failed":
      return (
        <>
          <Notice icon="alert" tone="bad" title={copy.failed.title} body={copy.failed.body} />
          <Button title={landing.tryAgain} onPress={onReadAgain} />
        </>
      )
    case "logIn":
    case "noAccount":
      return (
        <SignedOutLink
          step={step}
          copy={signedOut}
          remembered={remembered}
          signingIn={signingIn}
          openInBrowser={openInBrowser}
          onLogIn={onLogIn}
        />
      )
    case "own":
      return (
        <>
          <Notice icon="info" title={copy.own.title} body={copy.own.body} />
          <Button
            icon="share-forward"
            title={landing.shareLink}
            onPress={() => void shareOwn(step.link, tag)}
          />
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
