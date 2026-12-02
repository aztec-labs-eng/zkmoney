import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native"
import { Announced, space, Text, TextButton } from "@obsidion/mobile-ds"
import { debugText, failureWords } from "../../logic/failure/failure"
import type { Reports } from "../../logic/report/report"
import { ReportAction } from "../ReportAction/ReportAction"
import { copy, tryAgain } from "./FailureMessage.copy"

/** A failure in the app's words, its debug text, Try again where the request can run again, and Report when it is a fault to report. */
export function FailureMessage({
  failure,
  reports,
  onRetry,
  style,
}: {
  failure: EngineFailure
  reports: Reports
  onRetry?(): void
  style?: StyleProp<ViewStyle>
}) {
  const words = failureWords(failure, copy)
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

/** A failure's code and debug text, which this test build shows in release too. */
export function Debug({ text }: { text: string }) {
  return (
    <Text variant="caption" tone="muted" selectable>
      {text}
    </Text>
  )
}

const styles = StyleSheet.create({ failure: { gap: space[4] }, retry: { alignSelf: "flex-start" } })
