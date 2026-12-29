import { useState, type ReactNode } from "react"
import { Linking, StyleSheet, View } from "react-native"
import {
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
import type { RouteNote, SignInRoute } from "../../logic/passkey/passkey"
import type { Reports } from "../../logic/report/report"
import type { WalletSheet } from "../../logic/walletFirst/walletFirst"
import { DemoHold } from "../DemoHold/DemoHold"
import { copy as failureCopy } from "../FailureMessage/FailureMessage.copy"
import { Debug } from "../FailureMessage/FailureMessage"
import { ReportAction } from "../ReportAction/ReportAction"
import { copy } from "./WayInSheet.copy"

interface Props {
  sheet: WalletSheet
  /** The failures the person reported, for Report under a failure the sheet shows. */
  reports: Reports
  /** Absent when this build cannot sign in, and before the page names its network. */
  route?: SignInRoute["kind"]
  /** The line under the buttons on how this build signs in. */
  routeNote?: RouteNote
  /** Logs in as the remembered account. */
  onLogIn(): void
  /** Logs in with any passkey of the domain, another device's included. */
  onAnotherPasskey(): void
  /** Starts the sign-up. */
  onCreate(): void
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
 * The app's own sheet over the welcome, for a way in that waits on the person: a passkey that opens
 * no wallet, an account still on the previous version, Android's missing passkey and the @tag a
 * passkey doesn't carry.
 */
export function WayInSheet({
  sheet,
  reports,
  route,
  routeNote,
  onLogIn,
  onAnotherPasskey,
  onCreate,
  onConfirmTag,
  onCancelTag,
  onDemo,
}: Props) {
  const off = !route
  const note = routeNote && copy[routeNote]
  const links = (...buttons: ReactNode[]) => <View style={styles.links}>{buttons}</View>
  let head: ReactNode
  let actions: ReactNode
  let legal = false
  switch (sheet.kind) {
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
          <Button title={copy.create} isDisabled={route !== "prompt"} onPress={onCreate} />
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
    <Sheet>
      <DemoHold onDemo={onDemo}>{head}</DemoHold>
      <View style={styles.actions}>
        {actions}
        {onDemo &&
          DEMO_ENTRY.kind === "link" &&
          links(<TextButton key="demo" label={copy.demo} onPress={onDemo} />)}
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
