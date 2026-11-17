import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import { StyleSheet, View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import {
  Announced,
  Backdrop,
  BrandLockup,
  Button,
  Card,
  color,
  GradientSpinner,
  size,
  space,
  Text,
} from "@obsidion/mobile-ds"
import { debugText } from "../../logic/failure/failure"
import type { SignInRoute } from "../../logic/passkey/passkey"
import { Debug, FailureMessage } from "../FailureMessage/FailureMessage"
import { copy } from "./SignInScreen.copy"

interface Props {
  /** Absent when this build cannot sign in. */
  route?: SignInRoute["kind"]
  busy: boolean
  failure?: EngineFailure
  /** The last sign-out could not delete the account's data. */
  dataStayed?: EngineFailure
  /** iOS ended the wallet page while it held the account. */
  sessionEnded?: boolean
  onSignIn(): void
}

/** The web wallet's landing, with its log in: signs in the account of a passkey. */
export function SignInScreen({ route, busy, failure, dataStayed, sessionEnded, onSignIn }: Props) {
  const insets = useSafeAreaInsets()
  const note = route === "recorded" ? copy.testPasskey : route ? undefined : copy.unavailable
  if (busy) {
    return (
      <View style={styles.screen}>
        <Backdrop kind="landing" />
        <View style={[styles.corner, { top: insets.top + space[20] }]}>
          <BrandLockup />
        </View>
        <View style={styles.center}>
          <Card tone="sheet" style={styles.card} accessible accessibilityLabel={copy.signingIn}>
            <GradientSpinner size={size.cardSpinner} />
            <Text variant="stage">{copy.signingIn}</Text>
          </Card>
        </View>
      </View>
    )
  }
  return (
    <View style={styles.screen}>
      <Backdrop kind="landing" />
      <View style={[styles.center, { paddingBottom: insets.bottom }]}>
        <View style={styles.hero}>
          <BrandLockup />
          <Text variant="landing" align="center" style={styles.title} accessibilityRole="header">
            {copy.title}
          </Text>
          <Text variant="lead" tone="secondary" align="center">
            {copy.lead}
          </Text>
        </View>
        <View style={styles.actions}>
          <Button title={copy.logIn} isDisabled={!route} onPress={onSignIn} />
          {failure ? (
            <FailureMessage failure={failure} style={styles.message} />
          ) : (
            dataStayed && (
              <View style={styles.message}>
                <Announced tone="warn" align="center">
                  {copy.dataStayed}
                </Announced>
                <Debug text={debugText(dataStayed)} />
              </View>
            )
          )}
          {sessionEnded && !failure && (
            <Announced tone="secondary" align="center">
              {copy.sessionEnded}
            </Announced>
          )}
          {note && (
            <Text variant="fine" tone="secondary" align="center">
              {note}
            </Text>
          )}
        </View>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.canvas, overflow: "hidden" },
  corner: { position: "absolute", left: space[16] },
  center: { flex: 1, justifyContent: "center", paddingHorizontal: space[16], gap: space[32] },
  hero: { alignItems: "center", gap: space[12] },
  title: { marginTop: space[20] },
  actions: { gap: space[16] },
  message: { alignItems: "center" },
  card: {
    alignItems: "center",
    gap: space[16],
    paddingHorizontal: space[24],
    paddingVertical: space[32],
  },
})
