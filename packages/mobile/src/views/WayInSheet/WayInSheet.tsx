import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import { useRef, type ReactNode } from "react"
import * as Haptics from "expo-haptics"
import { Alert, Linking, Pressable, StyleSheet, View } from "react-native"
import {
  Announced,
  Avatar,
  BrandTile,
  Button,
  Disc,
  LinkRow,
  Sheet,
  SheetHead,
  size,
  space,
  Text,
  TextButton,
} from "@obsidion/mobile-ds"
import { DEMO_ENTRY } from "../../logic/demo/demoEntry"
import { debugText, failureWords } from "../../logic/failure/failure"
import { fill } from "../../logic/fill/fill"
import { PRIVACY_URL, TERMS_URL } from "../../logic/legal/legal"
import type { SignInRoute } from "../../logic/passkey/passkey"
import type { WalletSheet } from "../../logic/walletFirst/walletFirst"
import { copy as failureCopy } from "../FailureMessage/FailureMessage.copy"
import { Debug, FailureMessage } from "../FailureMessage/FailureMessage"
import { copy } from "./WayInSheet.copy"

interface Props {
  sheet: WalletSheet
  /** Absent when this build cannot sign in. */
  route?: SignInRoute["kind"]
  /** The last sign-out could not delete the account's data. */
  dataStayed?: EngineFailure
  /** Logs in as the remembered account, or with any passkey on a phone that remembers none. */
  onLogIn(): void
  /** Logs in with any passkey of the domain, another device's included. */
  onAnotherPasskey(): void
  /** Forgets the remembered account, so the phone greets nobody. */
  onForget(): void
  /** Opens the demo, from the sheets that offer it. */
  onDemo?(): void
}

/**
 * The app's own sheet over Wallet, for a way in that waits on the person: the remembered account's
 * Welcome back, a passkey that opens no wallet, and a first run's log in and sign-up.
 */
export function WayInSheet({
  sheet,
  route,
  dataStayed,
  onLogIn,
  onAnotherPasskey,
  onForget,
  onDemo,
}: Props) {
  const held = useRef(false)
  const off = !route
  const note = route === "recorded" ? copy.testPasskey : route ? undefined : copy.unavailable
  const create = () => Alert.alert(copy.signUp.title, copy.signUp.body)
  const notYou = (tag: string) =>
    Alert.alert(fill(copy.notYou.title, { tag }), fill(copy.notYou.body, { tag }), [
      { text: copy.create, onPress: create },
      { text: fill(copy.notYou.forget, { tag }), style: "destructive", onPress: onForget },
      { text: copy.notYou.cancel, style: "cancel" },
    ])
  const links = (...buttons: ReactNode[]) => <View style={styles.links}>{buttons}</View>
  let head: ReactNode
  let actions: ReactNode
  let failure: EngineFailure | undefined
  let closed = false
  let legal = false
  switch (sheet.kind) {
    case "welcomeBack": {
      const { tag } = sheet
      head = (
        <SheetHead
          mark={<Avatar name={tag} size={size.sheetAvatar} />}
          title={fill(copy.welcomeBack, { tag })}
          subtitle={copy.logInLine}
        />
      )
      actions = (
        <>
          <Button title={fill(copy.logInAs, { tag })} isDisabled={off} onPress={onLogIn} />
          {links(
            <TextButton key="another" label={copy.anotherPasskey} onPress={onAnotherPasskey} />,
            <TextButton key="not" label={fill(copy.notYou.label, { tag })} onPress={() => notYou(tag)} />,
          )}
        </>
      )
      failure = sheet.failure
      closed = sheet.closed
      break
    }
    case "noWallet": {
      const { tag } = sheet
      head = (
        <SheetHead
          mark={<Disc icon="alert" tone="bad" size={size.sheetAvatar} />}
          title={copy.noWallet}
          subtitle={failureWords(sheet.failure, failureCopy)}
        />
      )
      actions = (
        <>
          <Button title={copy.tryAgain} isDisabled={off} onPress={onAnotherPasskey} />
          {links(
            tag ? (
              <TextButton key="as" label={fill(copy.logInAs, { tag })} onPress={onLogIn} />
            ) : (
              <TextButton key="create" label={copy.create} onPress={create} />
            ),
          )}
          <Debug text={debugText(sheet.failure)} />
        </>
      )
      break
    }
    case "firstRun":
      head = (
        <SheetHead
          mark={<BrandTile size={size.sheetAvatar} />}
          title={copy.title}
          subtitle={copy.lead}
        />
      )
      actions = (
        <>
          <Button title={copy.logIn} isDisabled={off} onPress={onLogIn} />
          <Button buttonStyle="secondary" title={copy.create} onPress={create} />
        </>
      )
      failure = sheet.failure
      closed = sheet.closed
      legal = true
      break
    case "noPasskey":
      head = (
        <SheetHead
          mark={<Disc icon="key" tone="control" size={size.sheetAvatar} />}
          title={copy.noPasskey}
          subtitle={copy.noPasskeyLine}
        />
      )
      actions = (
        <>
          <Button title={copy.create} onPress={create} />
          <Button
            buttonStyle="secondary"
            title={copy.otherDevice}
            isDisabled={off}
            onPress={onAnotherPasskey}
          />
        </>
      )
      legal = true
      break
  }
  return (
    <Sheet>
      {onDemo && DEMO_ENTRY.kind === "hold" ? (
        // Nothing shows the hold: the App Review notes describe it. The phone taps once when the
        // hold registers, and the demo opens as the finger lifts: a sheet taken down under a touch
        // leaves iOS to drop the next tap.
        <Pressable
          accessible={false}
          delayLongPress={DEMO_ENTRY.ms}
          onPressIn={() => (held.current = false)}
          onLongPress={() => {
            held.current = true
            void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)
          }}
          onPressOut={() => held.current && onDemo()}
        >
          {head}
        </Pressable>
      ) : (
        head
      )}
      <View style={styles.actions}>
        {actions}
        {onDemo &&
          DEMO_ENTRY.kind === "link" &&
          links(<TextButton key="demo" label={copy.demo} onPress={onDemo} />)}
        {closed && (
          <Text variant="caption" tone="secondary" align="center">
            {copy.closed}
          </Text>
        )}
        {failure ? (
          <FailureMessage failure={failure} style={styles.centered} />
        ) : (
          dataStayed && (
            <View style={styles.centered}>
              <Announced tone="warn" align="center">
                {copy.dataStayed}
              </Announced>
              <Debug text={debugText(dataStayed)} />
            </View>
          )
        )}
        {note && (
          <Text variant="fine" tone="secondary" align="center">
            {note}
          </Text>
        )}
      </View>
      {legal && (
        <LinkRow
          links={[
            { label: copy.terms, onPress: () => void Linking.openURL(TERMS_URL) },
            { label: copy.privacy, onPress: () => void Linking.openURL(PRIVACY_URL) },
          ]}
        />
      )}
    </Sheet>
  )
}

const styles = StyleSheet.create({
  actions: { gap: space[12] },
  links: { flexDirection: "row", justifyContent: "center", flexWrap: "wrap", gap: space[12] },
  centered: { alignItems: "center" },
})
