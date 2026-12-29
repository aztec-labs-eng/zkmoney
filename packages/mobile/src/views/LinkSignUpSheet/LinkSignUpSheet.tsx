import { useSyncExternalStore } from "react"
import { Linking, StyleSheet, View } from "react-native"
import {
  Announced,
  Button,
  Disc,
  Field,
  LinkRow,
  NoteLine,
  RingSpinner,
  Sheet,
  SheetHead,
  size,
  space,
  Text,
} from "@obsidion/mobile-ds"
import { exactDollars, grouped } from "../../logic/amount/amount"
import { typedTag } from "../../logic/contacts/contacts"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { debugText } from "../../logic/failure/failure"
import { fill } from "../../logic/fill/fill"
import { PRIVACY_URL, TERMS_URL } from "../../logic/legal/legal"
import { passkeySaved, tagLocked, troubleOf, type SignUp } from "../../logic/signUp/signUp"
import { tagPickable, tagVerdict, type TagVerdict } from "../../logic/signUp/tagPick"
import { DebugTrace, FailureMessage } from "../FailureMessage/FailureMessage"
import { ReportAction } from "../ReportAction/ReportAction"
import { SignUpSteps } from "../SignUpSteps/SignUpSteps"
import { copy as wayIn } from "../WayInSheet/WayInSheet.copy"
import { copy } from "./LinkSignUpSheet.copy"
import { useTagPick } from "./useTagPick"

interface Props {
  engine: EngineClient
  signUp: SignUp
  /** False when this build cannot ask for a passkey. */
  canAsk: boolean
  /**
   * Creates the account, or goes on from where the last try stopped. `tag` is the @tag the field
   * shows, and `picked` says the person typed it in place of the drawn one.
   */
  onContinue(tag: string, picked: boolean): void
  /** Takes the sheet down. Absent while a try runs. */
  onClose?(): void
}

/** The tag step's words under the field, for each verdict. */
const tagNote = (verdict: Exclude<TagVerdict, "drawn">, tag: string): string => {
  const words = copy.paylink.tag[verdict]
  return fill(words, { tag })
}

/** The paylink a sign-up started from, as the page read it: its amount, sender and note. */
function PaylinkLines({ engine, id }: { engine: EngineClient; id: string }) {
  const claims = engine.store("linkClaim")
  const read = useSyncExternalStore(claims.subscribe, claims.get)
  const view = read?.id === id ? read : undefined
  if (!view?.amount) return null
  const amount = grouped(exactDollars(view.amount.atomic, view.amount.decimals))
  return (
    <>
      <NoteLine
        center
        icon="link"
        label={
          view.senderTag
            ? fill(copy.paylink.from, { amount, tag: view.senderTag })
            : fill(copy.paylink.amount, { amount })
        }
      />
      {view.memo && (
        <NoteLine
          icon="chat-bubble"
          label={fill(copy.paylink.note, { note: view.memo })}
          spoken={view.memo}
          tile
        />
      )}
    </>
  )
}

/**
 * A sign-up from a paylink, over the welcome: the paylink, the account's @tag, and Continue, which
 * saves a passkey named for that tag. The tag shows before the passkey is asked for, and it can be
 * changed. A golden ticket pays for a typed tag alone, so its field starts empty. The claim sheet
 * takes over once the account opens.
 */
export function LinkSignUpSheet({ engine, signUp, canAsk, onContinue, onClose }: Props) {
  const { reports } = engine
  const ticket = signUp.linkOffer === "ticket"
  const pick = useTagPick(engine, !ticket, signUp.tag)
  const locked = tagLocked(signUp)
  // The saved passkey is named for the tag, so nothing is left to check or say about it.
  const verdict = passkeySaved(signUp) ? undefined : tagVerdict(pick)
  const tag = typedTag(pick.typed)
  // The passkey is named for the @tag, so it waits for the tag the field shows.
  const ready = (locked && pick.drawn !== undefined) || (!!verdict && tagPickable(verdict))
  /** Without a ticket, a tag other than the drawn one costs a chosen name's price. */
  const chosen = !ticket && verdict === "available"
  const trouble = troubleOf(signUp)
  const failed = trouble?.kind === "failed" || trouble?.kind === "saved" ? trouble : undefined
  const words = failed && (failed.kind === "saved" ? wayIn.signUpSaved : wayIn.signUpFailed)
  const busy = signUp.reached === "proving" ? copy.paylink.proving : copy.creating
  return (
    <Sheet onClose={onClose}>
      <SheetHead
        mark={<Disc icon="person" tone="control" size={size.sheetAvatar} />}
        title={copy.paylink.title}
        subtitle={signUp.linkOffer === "none" ? copy.paylink.claimAfter : copy.paylink.line}
      />
      {signUp.linkOffer && signUp.linkOffer !== "none" && <SignUpSteps step={locked ? 2 : 1} />}
      {signUp.link && <PaylinkLines engine={engine} id={signUp.link} />}
      <View style={styles.tag}>
        <Field
          label={copy.paylink.tag.label}
          leading="@"
          value={pick.typed}
          onChangeText={pick.type}
          autoCapitalize="none"
          editable={!locked}
          trailing={verdict === "checking" || verdict === "drawing" ? <RingSpinner /> : undefined}
          error={
            verdict === "taken" ||
            verdict === "blocked" ||
            verdict === "invalid" ||
            verdict === "unknown"
              ? tagNote(verdict, tag)
              : undefined
          }
        />
        {(verdict === "drawing" ||
          verdict === "drawn" ||
          verdict === "empty" ||
          verdict === "checking" ||
          verdict === "available") && (
          <Text variant="caption" tone="secondary" align="center">
            {verdict === "drawn"
              ? signUp.linkOffer === "paid"
                ? copy.paylink.tag.drawnPaid
                : copy.paylink.tag.drawnOwn
              : ticket && verdict === "empty"
              ? copy.paylink.tag.ticket
              : chosen
              ? fill(
                  signUp.linkOffer === "paid"
                    ? copy.paylink.tag.chosenPaid
                    : copy.paylink.tag.chosen,
                  { tag },
                )
              : tagNote(verdict, tag)}
          </Text>
        )}
      </View>
      <View style={styles.actions}>
        <Button
          title={signUp.busy ? busy : trouble ? copy.tryAgain : copy.continue}
          busy={signUp.busy}
          isDisabled={!canAsk || !ready}
          onPress={() =>
            onContinue(tag, passkeySaved(signUp) ? !!signUp.picked : tag !== pick.drawn)
          }
        />
        {trouble?.kind === "closed" && (
          <Text variant="caption" tone="secondary" align="center">
            {wayIn.closed}
          </Text>
        )}
        {(trouble?.kind === "refused" ||
          trouble?.kind === "noScreenLock" ||
          trouble?.kind === "unverified") && (
          <FailureMessage failure={trouble.failure} reports={reports} />
        )}
        {failed && words && (
          <View style={styles.centered}>
            <Announced tone="bad" align="center">
              {words}
            </Announced>
            <DebugTrace failure={failed.failure} engine={engine} />
            <ReportAction failure={failed.failure} title={words} reports={reports} />
          </View>
        )}
        {!canAsk && (
          <Text variant="fine" tone="secondary" align="center">
            {wayIn.unavailable}
          </Text>
        )}
      </View>
      <LinkRow
        links={[
          { label: wayIn.terms, onPress: () => void Linking.openURL(TERMS_URL) },
          { label: wayIn.privacy, onPress: () => void Linking.openURL(PRIVACY_URL) },
        ]}
      />
    </Sheet>
  )
}

const styles = StyleSheet.create({
  actions: { gap: space[12] },
  tag: { gap: space[8] },
  centered: { alignItems: "center", gap: space[4] },
})
