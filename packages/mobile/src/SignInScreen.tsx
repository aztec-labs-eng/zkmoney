import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import { StyleSheet, Text, View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { debugText } from "./failure"
import type { SignInRoute } from "./passkey"
import { copy } from "./SignInScreen.copy"
import { color, radius, space, type } from "./theme"
import { Announced, Backdrop, BrandLockup, Button, Debug, Failure, GradientSpinner } from "./ui"

interface Props {
  /** Absent when this build cannot sign in. */
  route?: SignInRoute["kind"]
  busy: boolean
  failure?: EngineFailure
  /** The last sign-out could not delete the account's data. */
  dataStayed?: EngineFailure
  onSignIn(): void
}

/** The web wallet's landing, with its log in: signs in the account of a passkey. */
export function SignInScreen({ route, busy, failure, dataStayed, onSignIn }: Props) {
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
          <View style={styles.card} accessible accessibilityLabel={copy.signingIn}>
            <GradientSpinner size={40} />
            <Text style={styles.cardLabel}>{copy.signingIn}</Text>
          </View>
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
          <Text style={styles.title} accessibilityRole="header">
            {copy.title}
          </Text>
          <Text style={styles.lead}>{copy.lead}</Text>
        </View>
        <View style={styles.actions}>
          <Button label={copy.logIn} disabled={!route} onPress={onSignIn} />
          {failure ? (
            <Failure failure={failure} style={styles.message} />
          ) : (
            dataStayed && (
              <View style={styles.message}>
                <Announced style={styles.notice}>{copy.dataStayed}</Announced>
                <Debug text={debugText(dataStayed)} />
              </View>
            )
          )}
          {note && <Text style={styles.note}>{note}</Text>}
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
  title: { ...type.landing, color: color.textPrimary, textAlign: "center", marginTop: space[20] },
  lead: { ...type.lead, color: color.textSecondary, textAlign: "center" },
  actions: { gap: space[16] },
  message: { alignItems: "center" },
  notice: { ...type.body, color: color.warn, textAlign: "center" },
  note: { ...type.fine, color: color.textSecondary, textAlign: "center" },
  card: {
    alignItems: "center",
    gap: space[16],
    padding: space[24],
    paddingVertical: space[32],
    borderRadius: radius[32],
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.06)",
    backgroundColor: color.sheet,
  },
  cardLabel: { ...type.stage, color: color.textPrimary },
})
