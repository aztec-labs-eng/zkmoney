import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native"
import { Announced, space, Text } from "@obsidion/mobile-ds"
import { debugText, failureWords } from "../../logic/failure/failure"
import type { Reports } from "../../logic/report/report"
import { ReportAction } from "../ReportAction/ReportAction"
import { copy } from "./FailureMessage.copy"

/** A failure in the app's words, its debug text, and Report when it is a fault to report. */
export function FailureMessage({
  failure,
  reports,
  style,
}: {
  failure: EngineFailure
  reports: Reports
  style?: StyleProp<ViewStyle>
}) {
  const words = failureWords(failure, copy)
  return (
    <View style={[styles.failure, style]}>
      <Announced tone="bad">{words}</Announced>
      <Debug text={debugText(failure)} />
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

const styles = StyleSheet.create({ failure: { gap: space[4] } })
