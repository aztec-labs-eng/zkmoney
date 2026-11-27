import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import { useSyncExternalStore } from "react"
import { StyleSheet, View } from "react-native"
import { Announced, Text, TextButton } from "@obsidion/mobile-ds"
import type { Reports } from "../../logic/report/report"
import { copy } from "./ReportAction.copy"

/**
 * Report, under a failure the person can report, as the web wallet's error modal offers it: one tap
 * sends the failure under `title`, the words the app showed, and the action then says what came of
 * it. Nothing for a failure that is no fault to report.
 */
export function ReportAction({
  failure,
  title,
  reports,
}: {
  failure: EngineFailure
  title: string
  reports: Reports
}) {
  const id = failure.report
  const status = useSyncExternalStore(reports.subscribe, () => (id ? reports.status(id) : "ready"))
  if (!id) return null
  return (
    <View style={styles.row}>
      {status === "ready" ? (
        <TextButton label={copy.report} onPress={() => void reports.send(failure, title)} />
      ) : status === "sending" ? (
        <Text variant="caption" tone="secondary">
          {copy.sending}
        </Text>
      ) : (
        <Announced variant="caption" tone="secondary">
          {status === "sent" ? copy.sent : copy.unsent}
        </Announced>
      )}
    </View>
  )
}

const styles = StyleSheet.create({ row: { flexDirection: "row" } })
