import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import { useRef, useState, type ReactNode } from "react"
import * as Haptics from "expo-haptics"
import { Alert, Linking, Pressable, StyleSheet, View } from "react-native"
import {
  Announced,
  Avatar,
  BrandTile,
  Button,
  Disc,
  Field,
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
import type { Reports } from "../../logic/report/report"
import type { WalletSheet } from "../../logic/walletFirst/walletFirst"
import { copy as failureCopy } from "../FailureMessage/FailureMessage.copy"
import { Debug, FailureMessage } from "../FailureMessage/FailureMessage"
import { ReportAction } from "../ReportAction/ReportAction"
import { copy } from "./WayInSheet.copy"

interface Props {
  sheet: WalletSheet
  /** The failures the person reported, for Report under a failure the sheet shows. */
  reports: Reports
  /** Absent when this build cannot sign in. */
  route?: SignInRoute["kind"]
  /** The last sign-out could not delete the account's data. */
  dataStayed?: EngineFailure
  /** Logs in as the remembered account, or with any passkey on a phone that remembers none. */
  onLogIn(): void
  /** Asks Face ID or a fingerprint again for the account the phone kept. */
  onUnlock(): void
  /** Logs in with any passkey of the domain, another device's included. */
  onAnotherPasskey(): void
  /** Forgets the remembered account, so the phone greets nobody. */
  onForget(): void
  /** Opens the sign-up. */
  onCreate(): void
  /** Closes the first-run sheet to a guest's Wallet. */
  onGuest(): void
  /** Answers the page's ask for the account's @tag with what the person typed. */
  onConfirmTag(typed: string): Promise<unknown>
  /** Ends the sign-in that asks for the @tag. */
  onCancelTag(): void
  /** Opens the demo, from the sheets that offer it. */
  onDemo?(): void
}

/** The field for the account's @tag, which the page checks against the hash the chain holds. */
function TagForm({
  wrongTag,
  onConfirm,
  onCancel,
}: {
  wrongTag?: string
  onConfirm(typed: string): Promise<unknown>
  onCancel(): void
}) {
  const [typed, setTyped] = useState("")
  const [checking, setChecking] = useState(false)
  const empty = !typed.trim()
  const confirm = () => {
    if (empty || checking) return
    setChecking(true)
    void onConfirm(typed).finally(() => setChecking(false))
  }
  return (
    <>
      <Field
        label={copy.needsTag.label}
        leading="@"
        value={typed}
        onChangeText={setTyped}
        onSubmitEditing={confirm}
        placeholder={copy.needsTag.placeholder}
        autoCapitalize="none"
        autoFocus
        error={wrongTag !== undefined && wrongTag === typed ? copy.needsTag.wrong : undefined}
      />
      <Button
        title={checking ? copy.needsTag.checking : copy.needsTag.confirm}
        isDisabled={empty || checking}
        onPress={confirm}
      />
      <View style={styles.links}>
        <TextButton label={copy.needsTag.cancel} onPress={onCancel} />
      </View>
    </>
  )
}

/**
 * The app's own sheet over Wallet, for a way in that waits on the person: the remembered account's
 * Welcome back, a passkey that opens no wallet, the @tag a passkey doesn't carry, and a first run's
 * log in and sign-up.
 */
export function WayInSheet({
  sheet,
  reports,
  route,
  dataStayed,
  onLogIn,
  onUnlock,
  onAnotherPasskey,
  onForget,
  onCreate,
  onGuest,
  onConfirmTag,
  onCancelTag,
  onDemo,
}: Props) {
  const held = useRef(false)
  const off = !route
  const note = route === "recorded" ? copy.testPasskey : route ? undefined : copy.unavailable
  const notYou = (tag: string) =>
    Alert.alert(fill(copy.notYou.title, { tag }), fill(copy.notYou.body, { tag }), [
      {
        text: copy.create,
        onPress: () => {
          onForget()
          onCreate()
        },
      },
      { text: fill(copy.notYou.forget, { tag }), style: "destructive", onPress: onForget },
      { text: copy.notYou.cancel, style: "cancel" },
    ])
  const links = (...buttons: ReactNode[]) => <View style={styles.links}>{buttons}</View>
  let head: ReactNode
  let actions: ReactNode
  let failure: EngineFailure | undefined
  let closed = false
  let legal = false
  let close: (() => void) | undefined
  switch (sheet.kind) {
    case "welcomeBack": {
      const { tag, unlock } = sheet
      const again = unlock?.kind === "cancelled"
      head = (
        <SheetHead
          mark={<Avatar name={tag} size={size.sheetAvatar} />}
          title={fill(copy.welcomeBack, { tag })}
          subtitle={
            !unlock
              ? copy.logInLine
              : again
                ? copy.unlockLine[unlock.method]
                : copy.relearnLine[unlock.method]
          }
        />
      )
      actions = (
        <>
          {again && <Button title={copy.unlock[unlock.method]} onPress={onUnlock} />}
          <Button
            buttonStyle={again ? "secondary" : "gradient"}
            title={fill(copy.logInAs, { tag })}
            isDisabled={off}
            onPress={onLogIn}
          />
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
              <TextButton key="create" label={copy.create} onPress={onCreate} />
            ),
          )}
          <Debug text={debugText(sheet.failure)} />
          {sheet.failure.report && (
            <View style={styles.centered}>
              <ReportAction
                failure={sheet.failure}
                title={failureWords(sheet.failure, failureCopy)}
                reports={reports}
              />
            </View>
          )}
        </>
      )
      break
    }
    case "firstRun":
      close = onGuest
      head = (
        <SheetHead
          mark={<BrandTile size={size.sheetAvatar} />}
          title={copy.title}
          subtitle={copy.lead}
          onClose={onGuest}
        />
      )
      actions = (
        <>
          <Button title={copy.logIn} isDisabled={off} onPress={onLogIn} />
          <Button buttonStyle="secondary" title={copy.create} onPress={onCreate} />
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
          <Button title={copy.create} onPress={onCreate} />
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
    case "needsTag":
      head = (
        <SheetHead
          mark={<Disc icon="person" tone="control" size={size.sheetAvatar} />}
          title={copy.needsTag.title}
          subtitle={copy.needsTag.line}
        />
      )
      actions = (
        <TagForm wrongTag={sheet.wrongTag} onConfirm={onConfirmTag} onCancel={onCancelTag} />
      )
      break
  }
  return (
    <Sheet onClose={close}>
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
          <FailureMessage failure={failure} reports={reports} style={styles.centered} />
        ) : (
          dataStayed && (
            <View style={styles.centered}>
              <Announced tone="warn" align="center">
                {copy.dataStayed}
              </Announced>
              <Debug text={debugText(dataStayed)} />
              <ReportAction failure={dataStayed} title={copy.dataStayed} reports={reports} />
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
  centered: { alignItems: "center", gap: space[4] },
})
