import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native"
import { Announced, space, Text, TextButton } from "@obsidion/mobile-ds"
import { debugText, failureWords } from "../../logic/failure/failure"
import { copy, tryAgain } from "./FailureMessage.copy"

/** A failure in the app's words, its debug text, and Try again where the request can run again. */
export function FailureMessage({
  failure,
  onRetry,
  style,
}: {
  failure: EngineFailure
  onRetry?(): void
  style?: StyleProp<ViewStyle>
}) {
  return (
    <View style={[styles.failure, style]}>
      <Announced tone="bad">{failureWords(failure, copy)}</Announced>
      <Debug text={debugText(failure)} />
      {onRetry && (
        <View style={styles.retry}>
          <TextButton label={tryAgain} onPress={onRetry} />
        </View>
      )}
    </View>
  )
}

/** A failure's code and debug text, which only a development build shows. */
export function Debug({ text }: { text: string }) {
  return __DEV__ ? (
    <Text variant="caption" tone="muted">
      {text}
    </Text>
  ) : null
}

const styles = StyleSheet.create({ failure: { gap: space[4] }, retry: { alignSelf: "flex-start" } })
