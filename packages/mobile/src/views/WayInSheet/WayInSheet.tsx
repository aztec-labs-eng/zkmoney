import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import { useRef, useState, type ReactNode } from "react"
import { Alert, Linking, Pressable, StyleSheet, View } from "react-native"
import {
  Announced,
  Avatar,
  BrandTile,
  Button,
  Disc,
  Field,
  haptic,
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
import type { KeptMissed, WalletSheet } from "../../logic/walletFirst/walletFirst"
import { AccountRow } from "../AccountRow/AccountRow"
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
  /** Opens a remembered account: with Face ID for the one the phone kept, else with its passkey. */
  onOpen(tag: string): void
  /** Removes a remembered account from the phone, once the person said yes. */
  onRemove(tag: string): void
  /** Opens the sign-up. */
  onCreate(): void
  /** Closes the first-run sheet to a guest's Wallet. */
  onGuest(): void
  /**
   * Brings Welcome back up again once the person closed the first run's sheet they chose from it.
   * The close took the sheet down, so Welcome back needs a sheet of its own.
   */
  onReturn(): void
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
 * The app's own sheet over Wallet, for a way in that waits on the person: the accounts the phone
 * remembers, a new account's Welcome back, a passkey that opens no wallet, the @tag a passkey
 * doesn't carry, and a first run's log in and sign-up.
 */
export function WayInSheet({
  sheet: asked,
  reports,
  route,
  dataStayed,
  onLogIn,
  onUnlock,
  onAnotherPasskey,
  onOpen,
  onRemove,
  onCreate,
  onGuest,
  onReturn,
  onConfirmTag,
  onCancelTag,
  onDemo,
}: Props) {
  const held = useRef(false)
  /** The account whose Remove a swipe shows. */
  const [swiped, setSwiped] = useState<string>()
  /** The person chose another account on a one-account Welcome back. */
  const [elsewhere, setElsewhere] = useState(false)
  /** Welcome back gives way to the first run's Log in and Create an account, until it closes. */
  const left = elsewhere && asked.kind === "welcomeBack" && !asked.registering
  const sheet: WalletSheet = left
    ? { kind: "firstRun", closed: asked.closed, ...(asked.failure && { failure: asked.failure }) }
    : asked
  const off = !route
  const note = route === "recorded" ? copy.testPasskey : route ? undefined : copy.unavailable
  const remove = (tag: string) =>
    Alert.alert(fill(copy.remove.title, { tag }), fill(copy.remove.body, { tag }), [
      { text: copy.remove.cancel, style: "cancel", onPress: () => setSwiped(undefined) },
      {
        text: copy.remove.confirm,
        style: "destructive",
        onPress: () => {
          setSwiped(undefined)
          onRemove(tag)
        },
      },
    ])
  /** A line under the title once Face ID or a fingerprint didn't open the account the phone kept. */
  const unlockLine = (unlock: KeptMissed) =>
    unlock.kind === "cancelled"
      ? copy.unlockLine[unlock.method]
      : unlock.kind === "stopped"
      ? copy.stoppedLine
      : copy.relearnLine[unlock.method]
  const links = (...buttons: ReactNode[]) => <View style={styles.links}>{buttons}</View>
  let head: ReactNode
  let actions: ReactNode
  let failure: EngineFailure | undefined
  let closed = false
  let legal = false
  let close: (() => void) | undefined
  switch (sheet.kind) {
    case "accounts": {
      const { tags, unlock } = sheet
      head = (
        <SheetHead
          title={copy.accounts.title}
          subtitle={unlock ? unlockLine(unlock) : copy.accounts.line}
        />
      )
      actions = (
        <>
          <View>
            {tags.map((tag) => (
              <AccountRow
                key={tag}
                tag={tag}
                open={swiped === tag}
                onOpen={() => {
                  setSwiped(undefined)
                  if (!off) onOpen(tag)
                }}
                onSwipe={(open) => setSwiped(open ? tag : undefined)}
                onRemove={() => remove(tag)}
              />
            ))}
          </View>
          {links(
            <TextButton key="another" label={copy.accounts.another} onPress={onAnotherPasskey} />,
            <TextButton key="create" label={copy.create} onPress={onCreate} />,
          )}
        </>
      )
      failure = sheet.failure
      closed = sheet.closed
      break
    }
    case "welcomeBack": {
      const { tag, unlock, registering } = sheet
      const again = unlock?.kind === "cancelled" || unlock?.kind === "stopped"
      head = (
        <SheetHead
          mark={<Avatar name={tag} size={size.sheetAvatar} />}
          title={fill(copy.welcomeBack, { tag })}
          subtitle={!unlock ? copy.logInLine : unlockLine(unlock)}
        />
      )
      actions = (
        <>
          {again && (
            <Button
              title={unlock.kind === "stopped" ? copy.tryAgain : copy.unlock[unlock.method]}
              onPress={onUnlock}
            />
          )}
          <Button
            buttonStyle={again ? "secondary" : "gradient"}
            title={fill(copy.logInAs, { tag })}
            isDisabled={off}
            onPress={onLogIn}
          />
          {links(
            registering ? (
              <TextButton key="another" label={copy.anotherPasskey} onPress={onAnotherPasskey} />
            ) : (
              <TextButton
                key="elsewhere"
                label={copy.accounts.another}
                onPress={() => setElsewhere(true)}
              />
            ),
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
    case "firstRun": {
      close = left ? onReturn : onGuest
      head = (
        <SheetHead
          mark={<BrandTile size={size.sheetAvatar} />}
          title={copy.title}
          subtitle={copy.lead}
          onBack={left ? () => setElsewhere(false) : undefined}
        />
      )
      actions = (
        <>
          <Button title={copy.logIn} isDisabled={off} onPress={left ? onAnotherPasskey : onLogIn} />
          <Button buttonStyle="secondary" title={copy.create} onPress={onCreate} />
        </>
      )
      failure = sheet.failure
      closed = sheet.closed
      legal = true
      break
    }
    case "notUpgraded":
      head = (
        <SheetHead
          mark={<Disc icon="alert" tone="warn" size={size.sheetAvatar} />}
          title={copy.notUpgraded.title}
          subtitle={copy.notUpgraded.line}
        />
      )
      actions = (
        <>
          <Button
            title={copy.notUpgraded.open}
            onPress={() => void Linking.openURL(sheet.webWallet)}
          />
          <Button
            buttonStyle="secondary"
            title={copy.tryAgain}
            isDisabled={off}
            onPress={onAnotherPasskey}
          />
        </>
      )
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
            haptic("held")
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
