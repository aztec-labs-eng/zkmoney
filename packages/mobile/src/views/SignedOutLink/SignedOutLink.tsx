import { Button, Callout, Notice, Text } from "@obsidion/mobile-ds"
import { fill } from "../../logic/fill/fill"
import type { SignedOutStep } from "../../logic/links/signedOut"
import type { LogInChoice } from "../../logic/passkeyChoice/passkeyChoice"
import { PasskeyChoices } from "../PasskeyChoiceSheet/PasskeyChoiceSheet"

/** A link's sheet's words for a phone with no account signed in. `{tag}` is a tag without its @. */
export interface SignedOutCopy {
  logIn: { body: string; button: string }
  noAccount: {
    body: string
    /** Scanned or pasted: there is no link to hand to the browser. */
    noBrowser: string
    button: string
  }
}

interface Props {
  step: SignedOutStep
  copy: SignedOutCopy
  /** The @tag of the account the phone remembers, which Log in opens. */
  remembered: string
  /** A sign-in runs. */
  signingIn: boolean
  /** The remembered account's keys, once Log in found several: they take Log in's place. */
  choices: readonly LogInChoice[] | undefined
  openInBrowser: (() => void) | undefined
  onLogIn(): void
  onChoose(credentialId: string, phoneKey?: true): void
}

/**
 * Log in as the account the phone remembers, else Open in browser, for a link the phone opened. A
 * plain function rather than a component, so its Button sits where the sheet's next step puts its
 * own, and stays mounted when a sign-in turns Log in into Claim. An account with several passkeys,
 * or a phone key on this phone, lists them in Log in's place, in the same sheet, once Log in is
 * tapped.
 */
export function signedOutLink({
  step,
  copy,
  remembered,
  signingIn,
  choices,
  openInBrowser,
  onLogIn,
  onChoose,
}: Props) {
  if (step.kind === "logIn")
    return (
      <>
        <Text tone="secondary" align="center">
          {fill(copy.logIn.body, { tag: remembered })}
        </Text>
        {choices ? (
          <PasskeyChoices choices={choices} onChoose={onChoose} />
        ) : (
          <Button title={copy.logIn.button} busy={signingIn} onPress={onLogIn} />
        )}
      </>
    )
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
}

/** A link's sheet while the page reads the link. */
export function LinkReading({ title }: { title: string }) {
  return <Notice center icon="link" title={title} busy />
}

/**
 * A link the page can't take, over Close: red for a refusal, grey for a link it can't read, which is
 * a result and no fault.
 */
export function LinkRefused({
  title,
  body,
  tone,
  close,
  onClose,
}: {
  title: string
  body: string
  tone: "bad" | "neutral"
  close: string
  onClose(): void
}) {
  return (
    <>
      <Callout tone={tone} title={title} body={body} announce />
      <Button buttonStyle="secondary" title={close} onPress={onClose} />
    </>
  )
}

/** A link the page couldn't read for want of the network, over Try again. */
export function LinkUnread({
  title,
  body,
  retry,
  onRetry,
}: {
  title: string
  body: string
  retry: string
  onRetry(): void
}) {
  return (
    <>
      <Callout tone="warn" icon="wifi-slash" title={title} body={body} announce />
      <Button title={retry} onPress={onRetry} />
    </>
  )
}
