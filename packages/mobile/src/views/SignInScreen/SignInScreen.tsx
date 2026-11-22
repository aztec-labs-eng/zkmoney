import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import { Linking, View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import {
  Announced,
  BrandLockup,
  Button,
  Card,
  GradientSpinner,
  LinkRow,
  size,
  space,
  Text,
  themedStyles,
} from "@obsidion/mobile-ds"
import { debugText } from "../../logic/failure/failure"
import type { SignInRoute } from "../../logic/passkey/passkey"
import { Debug, FailureMessage } from "../FailureMessage/FailureMessage"
import { copy } from "./SignInScreen.copy"

const TERMS_URL = "https://docs.zk.money/terms"
const PRIVACY_URL = "https://docs.zk.money/privacy-policy"

interface Props {
  /** Absent when this build cannot sign in. */
  route?: SignInRoute["kind"]
  busy: boolean
  failure?: EngineFailure
  /** The last sign-out could not delete the account's data. */
  dataStayed?: EngineFailure
  /** The @tag the phone remembers. */
  tag?: string
  /** Signs in the remembered account, or with any passkey when the phone remembers none. */
  onSignIn(): void
  /** Signs in with any passkey, beside the remembered account's sign-in. */
  onAnotherPasskey(): void
}

/**
 * The landing, with its log in: signs in the account of a passkey. A phone that remembers an
 * account offers its sign-in, and another passkey's beside it.
 */
export function SignInScreen({
  route,
  busy,
  failure,
  dataStayed,
  tag,
  onSignIn,
  onAnotherPasskey,
}: Props) {
  const styles = useStyles()
  const insets = useSafeAreaInsets()
  const note = route === "recorded" ? copy.testPasskey : route ? undefined : copy.unavailable
  if (busy) {
    return (
      <View style={styles.screen}>
        <View style={[styles.corner, { top: insets.top + space[20] }]}>
          <BrandLockup />
        </View>
        <View style={styles.center}>
          <Card style={styles.card} accessible accessibilityLabel={copy.signingIn}>
            <GradientSpinner size={size.cardSpinner} />
            <Text variant="stage">{copy.signingIn}</Text>
          </Card>
        </View>
      </View>
    )
  }
  return (
    <View style={styles.screen}>
      <View style={[styles.center, { paddingBottom: insets.bottom + space[40] }]}>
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
          <Button
            title={tag ? copy.logInAs(tag) : copy.logIn}
            isDisabled={!route}
            onPress={onSignIn}
          />
          {tag && (
            <Button
              buttonStyle="secondary"
              title={copy.anotherPasskey}
              isDisabled={!route}
              onPress={onAnotherPasskey}
            />
          )}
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
          {note && (
            <Text variant="fine" tone="secondary" align="center">
              {note}
            </Text>
          )}
        </View>
      </View>
      <View style={[styles.legal, { bottom: insets.bottom + space[24] }]}>
        <LinkRow
          links={[
            { label: copy.terms, onPress: () => void Linking.openURL(TERMS_URL) },
            { label: copy.privacy, onPress: () => void Linking.openURL(PRIVACY_URL) },
          ]}
        />
      </View>
    </View>
  )
}

const useStyles = themedStyles(({ color }) => ({
  screen: { flex: 1, backgroundColor: color.canvas, overflow: "hidden" },
  corner: { position: "absolute", left: space[16] },
  center: {
    flex: 1,
    justifyContent: "center",
    paddingHorizontal: space[16],
    paddingTop: space[40],
    gap: space[32],
  },
  legal: { position: "absolute", left: 0, right: 0 },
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
}))
