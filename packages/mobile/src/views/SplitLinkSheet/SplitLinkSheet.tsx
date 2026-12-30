import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import { StyleSheet, View } from "react-native"
import { Button, Disc, Notice, PickRow, Text, TextButton, size, space } from "@obsidion/mobile-ds"
import type { EngineContacts } from "@obsidion/mobile-engine/protocol"
import { payeeName } from "@obsidion/wallet-features/contactName"
import notReady from "@obsidion/wallet-features/requests/LinkNotReady/LinkNotReady.copy"
import landing from "@obsidion/wallet-features/requests/RequestLandingScreen/RequestLandingScreen.copy"
import shareCopy from "@obsidion/wallet-features/splits/SharePaySheet/SharePaySheet.copy"
import splitCopy from "@obsidion/wallet-features/splits/SplitLandingScreen/SplitLandingScreen.copy"
import billCopy from "@obsidion/wallet-features/splits/SplitScreen/SplitScreen.copy"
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

type Pick = Extract<SplitStep, { kind: "pick" }>

interface Props extends LinkSheetProps {
  /** The signed-in account's contacts, which name the requester as the person saved them. */
  contacts: EngineContacts | undefined
  /** Opens the pay sheet on the requester's @tag, for the share's request; false while no account is ready. */
  onPay(tag: string, request: PaidRequest): boolean
}

/**
 * A split link, as the web's split link shows it: the names still owing to pick one from, who has
 * paid, then Continue to the pay sheet (internal-docs/mobile/README.md, "Paying a split link"). A
 * payer not on the list takes the open place, or picks one by its amount when the amounts differ.
 * A share the list takes without a pick goes straight to the pay sheet. A crypto wallet, a bank or
 * a pay app pays it in the browser. Log in comes first on a phone that remembers an account, and
 * the browser pays it on one with none.
 */
export function SplitLinkSheet({
  engine,
  link,
  contacts,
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
  /** The requester's @tag, as the sheet writes it. */
  const at = tag && `@${tag}`
  // A payer not on the list picks an open place by its amount, when the amounts differ. A list that
  // names nobody still owing opens on the amounts, with nothing to go back to.
  const [placing, setPlacing] = useState(false)
  const placesOnly = step.kind === "pick" && !!step.places && step.choices.length === 0
  const places = step.kind === "pick" && (placing || placesOnly) ? step.places : undefined
  // A payer whose share will open without a pick waits on sends as a reading sheet, not an empty list.
  const autoWaiting =
    step.kind === "pick" &&
    step.checking &&
    ((step.choices.length === 0 && !step.places) || !!view?.own)
  // As on the web, a share the list takes without a pick goes straight to the pay sheet, once.
  const taken = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (step.kind !== "pay" || taken.current === step.share.request.id) return
    if (onPay(tag, step.share.request)) taken.current = step.share.request.id
  })
  const caption = fill(splitCopy.caption, {
    total: view?.total ?? "",
    count: String(view?.people ?? 0),
  })
  // As on the web, the head names whom to pay only where there is a share to pay.
  const subtitle = places
    ? splitCopy.pickAmount
    : step.kind === "pick" && !autoWaiting
    ? caption
    : at && (step.kind === "logIn" || step.kind === "noAccount" || step.kind === "pay")
    ? fill(splitCopy.payTag, { tag: at })
    : undefined
  const pay = (share: SplitShareOffer) => {
    onPay(tag, share.request)
  }

  return (
    <LinkSheetFrame
      title={view?.note || splitCopy.title}
      subtitle={subtitle}
      note={undefined}
      {...(places && !placesOnly && { onBack: () => setPlacing(false) })}
      onClose={onClose}
    >
      <Body
        step={autoWaiting ? { kind: "reading" } : step}
        places={places}
        tag={at}
        caption={caption}
        seen={fill(view?.note ? shareCopy.seen : shareCopy.seenUntitled, {
          name: payeeName(contacts?.all ?? [], tag),
          note: view?.note ?? "",
        })}
        remembered={remembered ?? ""}
        signingIn={signingIn}
        choices={choices}
        openInBrowser={link.openInBrowser}
        onPay={pay}
        onPlaces={() => setPlacing(true)}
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
  places,
  tag,
  caption,
  seen,
  remembered,
  signingIn,
  choices,
  openInBrowser,
  onPay,
  onPlaces,
  onReadAgain,
  onLogIn,
  onChoose,
  onClose,
}: {
  step: SplitStep
  /** The open places to pick one by amount, while that step shows. */
  places: readonly SplitShareOffer[] | undefined
  /** The requester's @tag. */
  tag: string
  /** The bill's total and how many ways, which names the list of names for VoiceOver. */
  caption: string
  /** Under a paid share: the requester sees it paid. */
  seen: string
  remembered: string
  signingIn: boolean
  choices: Props["choices"]
  openInBrowser: (() => void) | undefined
  onPay(share: SplitShareOffer): void
  onPlaces(): void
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
    case "pay":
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
      // The web's pay sheet on a share already paid.
      return (
        <>
          <Notice
            icon="check"
            tone="brand"
            title={fill(shareCopy.paid, { amount: step.share.shown })}
            body={seen}
          />
          <Button title={billCopy.done} onPress={onClose} />
        </>
      )
    case "pick":
      return (
        <>
          {places ? (
            <Places places={places} checking={step.checking} onPay={onPay} />
          ) : (
            <Picker step={step} tag={tag} label={caption} onPay={onPay} onPlaces={onPlaces} />
          )}
          {otherWays}
        </>
      )
  }
}

/**
 * The names still owing, each a radio, and who has paid, dimmed. Continue opens the pay sheet on the
 * name picked. Who isn't on the list takes the open place, or picks one by its amount.
 */
function Picker({
  step,
  tag,
  label,
  onPay,
  onPlaces,
}: {
  step: Pick
  /** The requester's @tag. */
  tag: string
  /** What VoiceOver names the list of names by. */
  label: string
  onPay(share: SplitShareOffer): void
  onPlaces(): void
}) {
  const [picked, setPicked] = useState<string>()
  const chosen = step.choices.find((share) => share.request.id === picked)
  // Until the page knows whether the account paid a share already, no share opens the pay sheet.
  const { checking, open, places } = step
  const notOnList = () => {
    if (places) onPlaces()
    else if (open) onPay(open)
  }
  return (
    <>
      <View style={styles.rows}>
        {step.choices.length > 0 && (
          <View accessibilityRole="radiogroup" accessibilityLabel={label} style={styles.rows}>
            {step.choices.map((share) => (
              <PickRow
                key={share.request.id}
                name={share.name ?? share.shown}
                value={share.shown}
                checked={share === chosen}
                onPick={() => setPicked(share.request.id)}
              />
            ))}
          </View>
        )}
        {step.paid.map(({ name, detail }, i) => (
          <PickRow key={`paid-${i}`} name={name} detail={detail} value={splitCopy.paidRow} />
        ))}
      </View>
      {step.choices.length > 0 && (
        <Button
          title={splitCopy.continue}
          isDisabled={!chosen || checking}
          onPress={() => chosen && onPay(chosen)}
        />
      )}
      {open || places ? (
        <View style={styles.links}>
          <TextButton
            label={splitCopy.notOnList}
            tone="link"
            disabled={checking}
            onPress={notOnList}
          />
        </View>
      ) : (
        step.ask && (
          <Text tone="secondary" align="center">
            {fill(splitCopy.askToAdd, { tag })}
          </Text>
        )
      )}
    </>
  )
}

/** The open places by amount, when they differ: Pay on each one still owed, Paid on the rest. */
function Places({
  places,
  checking,
  onPay,
}: {
  places: readonly SplitShareOffer[]
  checking: boolean
  onPay(share: SplitShareOffer): void
}) {
  const mark = <Disc icon="link" tone="control" size={size.pickMark} />
  return (
    <View style={styles.rows}>
      {places.map((place) => (
        <PickRow
          key={place.request.id}
          name={place.shown}
          leading={mark}
          {...(place.paid
            ? { value: splitCopy.paidRow }
            : {
                action: (
                  <TextButton
                    label={splitCopy.pay}
                    accessibilityLabel={`${splitCopy.pay} ${place.shown}`}
                    tone="brand"
                    disabled={checking}
                    onPress={() => onPay(place)}
                  />
                ),
              })}
        />
      ))}
    </View>
  )
}

const styles = StyleSheet.create({
  rows: { gap: space[8] },
  links: { flexDirection: "row", justifyContent: "center" },
})
