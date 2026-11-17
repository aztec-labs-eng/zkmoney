import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native"
import { Announced, space, Text } from "@obsidion/mobile-ds"
import { debugText, failureWords } from "../../logic/failure/failure"
import { copy } from "./FailureMessage.copy"

/** A failure in the app's words, and its debug text. */
export function FailureMessage({
  failure,
  style,
}: {
  failure: EngineFailure
  style?: StyleProp<ViewStyle>
}) {
  return (
    <View style={[styles.failure, style]}>
      <Announced tone="bad">{failureWords(failure, copy)}</Announced>
      <Debug text={debugText(failure)} />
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

const styles = StyleSheet.create({ failure: { gap: space[4] } })
