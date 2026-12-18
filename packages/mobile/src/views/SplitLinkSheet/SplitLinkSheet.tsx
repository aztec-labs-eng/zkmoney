import { useSyncExternalStore } from "react"
import { Button, GroupLabel, ListRow, Notice, Text } from "@obsidion/mobile-ds"
import notReady from "@obsidion/wallet-features/requests/LinkNotReady/LinkNotReady.copy"
import landing from "@obsidion/wallet-features/requests/RequestLandingScreen/RequestLandingScreen.copy"
import splitCopy from "@obsidion/wallet-features/splits/SplitLandingScreen/SplitLandingScreen.copy"
import { fill } from "../../logic/fill/fill"
import { splitStep, type SplitShareOffer, type SplitStep } from "../../logic/links/splitSheet"
import { LinkSheetFrame, type LinkSheetProps } from "../LinkSheetFrame/LinkSheetFrame"
import type { PaidRequest } from "../PaySheet/PaySheet"
import { LinkReading, LinkRefused, LinkUnread, signedOutLink } from "../SignedOutLink/SignedOutLink"
import { copy } from "./SplitLinkSheet.copy"

/** The sheet's words for a phone with no account signed in. */
const signedOut = {
  logIn: { ...copy.logIn, button: landing.logIn },
  noAccount: copy.noAccount,
}

interface Props extends LinkSheetProps {
  /** Opens the pay sheet on the requester's @tag, for the share's request. */
  onPay(tag: string, request: PaidRequest): void
}

/**
 * A split link: the bill, then the shares still owed, who has paid and the open place, as the web's
 * split link lists them. A share opens the pay sheet on its amount (internal-docs/mobile/README.md,
 * "Paying a split link"). A crypto wallet, a bank or a pay app pays it in the browser. Log in comes
 * first on a phone that remembers an account, and the browser pays it on one with none.
 */
export function SplitLinkSheet({
  engine,
  link,
  remembered,
  signingIn,
  choices,
  onLogIn,
  onChoose,
  onPay,
  onClose,
}: Props) {
  const splits = engine.store("linkSplit")
  const read = useSyncExternalStore(splits.subscribe, splits.get)
  const view = read?.id === link.id ? read : undefined
  const step = splitStep(view, { remembered: !!remembered })
  const tag = view?.tag ?? ""
  const subtitle =
    step.kind === "pick"
      ? fill(splitCopy.caption, { total: view?.total ?? "", count: String(view?.people ?? 0) })
      : tag && step.kind !== "mine"
      ? fill(splitCopy.payTag, { tag })
      : undefined

  return (
    <LinkSheetFrame
      title={view?.note || splitCopy.title}
      subtitle={subtitle}
      note={undefined}
      onClose={onClose}
    >
      <Body
        step={step}
        tag={tag}
        remembered={remembered ?? ""}
        signingIn={signingIn}
        choices={choices}
        openInBrowser={link.openInBrowser}
        onPay={(share) => onPay(tag, share.request)}
        onReadAgain={() => void engine.request("readLinkAgain", { id: link.id })}
        onLogIn={onLogIn}
        onChoose={onChoose}
        onClose={onClose}
      />
    </LinkSheetFrame>
  )
}

function Body({
  step,
  tag,
  remembered,
  signingIn,
  choices,
  openInBrowser,
  onPay,
  onReadAgain,
  onLogIn,
  onChoose,
  onClose,
}: {
  step: SplitStep
  tag: string
  remembered: string
  signingIn: boolean
  choices: Props["choices"]
  openInBrowser: (() => void) | undefined
  onPay(share: SplitShareOffer): void
  onReadAgain(): void
  onLogIn(): void
  onChoose: Props["onChoose"]
  onClose(): void
}) {
  const close = <Button buttonStyle="secondary" title={copy.close} onPress={onClose} />
  // The web's split link takes a crypto wallet, a bank and a pay app too: the browser pays with those.
  const otherWays = openInBrowser && (
    <>
      <Text tone="secondary" align="center">
        {copy.otherWays}
      </Text>
      <Button
        buttonStyle="secondary"
        icon="share-box"
        title={copy.noAccount.button}
        onPress={openInBrowser}
      />
    </>
  )
  switch (step.kind) {
    case "reading":
      return <LinkReading title={copy.reading} />
    case "missing":
      return (
        <Notice icon="link" title={notReady.almostReady} body={notReady.justCreated.split} busy />
      )
    case "refused":
      return (
        <LinkRefused
          title={splitCopy.unreadable}
          body={landing.unreadableBody}
          tone="neutral"
          close={copy.close}
          onClose={onClose}
        />
      )
    case "failed":
      return <LinkUnread {...copy.failed} retry={splitCopy.tryAgain} onRetry={onReadAgain} />
    case "cancelled":
      return (
        <>
          <Notice icon="info" title={fill(splitCopy.cancelled, { tag })} />
          {close}
        </>
      )
    case "settled":
      return (
        <>
          <Notice icon="check" tone="brand" title={splitCopy.settled} />
          {close}
        </>
      )
    case "logIn":
    case "noAccount":
      return signedOutLink({
        step,
        copy: signedOut,
        remembered,
        signingIn,
        choices,
        openInBrowser,
        onLogIn,
        onChoose,
      })
    case "mine":
      return (
        <>
          <Notice icon="info" title={copy.mine.title} body={copy.mine.body} />
          {close}
        </>
      )
    case "sent":
      return (
        <>
          <Notice
            icon="check"
            tone="brand"
            title={fill(splitCopy.youPaid, { amount: step.share.shown })}
          />
          {close}
        </>
      )
    case "pay":
      return (
        <>
          <ListRow title={splitCopy.yourShare} aside={step.share.shown} />
          <Button title={splitCopy.pay} onPress={() => onPay(step.share)} />
          {otherWays}
        </>
      )
    case "pick": {
      // Until the page knows whether the account paid a share already, no share opens the pay sheet.
      const pay = step.checking ? undefined : onPay
      return (
        <>
          {step.choices.map((share) => (
            <ListRow
              key={share.request.id}
              title={share.name}
              aside={share.shown}
              {...(pay && { onPress: () => pay(share) })}
            />
          ))}
          {step.paid.map(({ name, detail }, i) => (
            <ListRow key={`paid-${i}`} title={name} subtitle={detail} aside={splitCopy.paidRow} />
          ))}
          {step.open && (
            <Place
              share={step.open}
              title={splitCopy.notOnList}
              amount={step.open.shown}
              onPay={pay}
            />
          )}
          {step.places && (
            <>
              <GroupLabel>{splitCopy.pickAmount}</GroupLabel>
              {step.places.map((share) => (
                <Place key={share.request.id} share={share} title={share.shown} onPay={pay} />
              ))}
            </>
          )}
          {step.ask && (
            <Text tone="secondary" align="center">
              {fill(splitCopy.askToAdd, { tag })}
            </Text>
          )}
          {otherWays}
        </>
      )
    }
  }
}

/** An open place, set apart from the names: Paid once someone paid it, else it opens the pay sheet. */
function Place({
  share,
  title,
  amount,
  onPay,
}: {
  share: SplitShareOffer
  title: string
  amount?: string
  onPay: ((share: SplitShareOffer) => void) | undefined
}) {
  if (share.paid) return <ListRow dashed title={title} aside={splitCopy.paidRow} />
  return (
    <ListRow dashed title={title} aside={amount} {...(onPay && { onPress: () => onPay(share) })} />
  )
}
