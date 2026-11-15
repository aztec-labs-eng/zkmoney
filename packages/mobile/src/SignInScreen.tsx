import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import type { ReactNode } from "react"
import { StyleSheet, Text, View } from "react-native"
import { debugText } from "./failure"
import type { SignInRoute } from "./passkey"
import { copy } from "./SignInScreen.copy"
import { color, space, typography } from "./theme"
import { Cta, Debug, Failure, Header, Message, Notice, Screen } from "./ui"

interface Props {
  /** Absent when this build cannot sign in. */
  route?: SignInRoute["kind"]
  busy: boolean
  failure?: EngineFailure
  /** The last sign-out could not delete the account's data. */
  dataStayed?: EngineFailure
  onSignIn(): void
  footer?: ReactNode
}

/** Signs in the account of a passkey. */
export function SignInScreen({ route, busy, failure, dataStayed, onSignIn, footer }: Props) {
  const note = route === "recorded" ? copy.testPasskey : route ? undefined : copy.unavailable
  return (
    <Screen spread>
      <Header title={copy.title} lead={copy.lead} />

      <View style={styles.actions}>
        {failure ? (
          <Message>
            <Failure failure={failure} />
          </Message>
        ) : (
          dataStayed && (
            <Message>
              <Notice>{copy.dataStayed}</Notice>
              <Debug text={debugText(dataStayed)} />
            </Message>
          )
        )}
        <Cta kind="gradient" label={copy.signIn} busy={busy} disabled={!route} onPress={onSignIn} />
        {note && <Text style={styles.note}>{note}</Text>}
        {footer}
      </View>
    </Screen>
  )
}

const styles = StyleSheet.create({
  actions: { gap: space[12] },
  note: { ...typography.caption, color: color.textMuted, textAlign: "center" },
})
