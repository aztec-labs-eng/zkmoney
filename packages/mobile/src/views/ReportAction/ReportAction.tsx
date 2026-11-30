import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import { useState, useSyncExternalStore } from "react"
import { StyleSheet, View } from "react-native"
import { Announced, Text, TextButton } from "@obsidion/mobile-ds"
import type { Reports } from "../../logic/report/report"
import { copy } from "./ReportAction.copy"

/**
 * Report, under a failure the person can report, as the web wallet's error modal offers it: one tap
 * sends the failure under `title`, the words the app showed, and the action then says what came of
 * it. VoiceOver hears that only after the tap here, not each time a view of a reported failure
 * mounts. Nothing for a failure that is no fault to report.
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
  const [tapped, setTapped] = useState(false)
  const status = useSyncExternalStore(reports.subscribe, () => (id ? reports.status(id) : "ready"))
  if (!id) return null
  return (
    <View style={styles.row}>
      {status === "ready" ? (
        <TextButton
          label={copy.report}
          onPress={() => {
            setTapped(true)
            void reports.send(failure, title)
          }}
        />
      ) : status === "sending" ? (
        <Text variant="caption" tone="secondary">
          {copy.sending}
        </Text>
      ) : tapped ? (
        <Announced variant="caption" tone="secondary">
          {status === "sent" ? copy.sent : copy.unsent}
        </Announced>
      ) : (
        <Text variant="caption" tone="secondary">
          {status === "sent" ? copy.sent : copy.unsent}
        </Text>
      )}
    </View>
  )
}

const styles = StyleSheet.create({ row: { flexDirection: "row" } })
