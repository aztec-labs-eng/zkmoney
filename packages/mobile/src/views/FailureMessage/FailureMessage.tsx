import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native"
import { Announced, space, Text, TextButton } from "@obsidion/mobile-ds"
import { debugText, failureWords } from "../../logic/failure/failure"
import { fill } from "../../logic/fill/fill"
import type { Reports } from "../../logic/report/report"
import { ReportAction } from "../ReportAction/ReportAction"
import { copy, tryAgain } from "./FailureMessage.copy"

/**
 * A failure in the app's words, its debug text, Try again where the request can run again, and Report
 * when it is a fault to report. `tag`, without its @, names the payee in the words that name one.
 * `words` stand in for the app's, as a move's say whether its money moved.
 */
export function FailureMessage({
  failure,
  reports,
  tag = "",
  words: own,
  onRetry,
  style,
}: {
  failure: EngineFailure
  reports: Reports
  tag?: string
  words?: string
  onRetry?(): void
  style?: StyleProp<ViewStyle>
}) {
  const words = own ?? fill(failureWords(failure, copy), { tag })
  return (
    <View style={[styles.failure, style]}>
      <Announced tone="bad">{words}</Announced>
      <Debug text={debugText(failure)} />
      {onRetry && (
        <View style={styles.retry}>
          <TextButton label={tryAgain} onPress={onRetry} />
        </View>
      )}
      <ReportAction failure={failure} title={words} reports={reports} />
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
