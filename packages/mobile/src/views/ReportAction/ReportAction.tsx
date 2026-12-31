import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import { useState, useSyncExternalStore } from "react"
import { StyleSheet, View } from "react-native"
import { Announced, Text, TextButton, type CalloutAction } from "@obsidion/mobile-ds"
import type { Reports } from "../../logic/report/report"
import { copy } from "./ReportAction.copy"

/**
 * Report, under a failure the person can report, as the web wallet's error modal offers it: one tap
 * sends the failure under `title`, the words the app showed, and the action then says what came of
 * it. VoiceOver hears that only after the tap here, not each time a view of a reported failure
 * mounts. Nothing for a failure that is no fault to report.
 */
export function ReportAction(props: { failure: EngineFailure; title: string; reports: Reports }) {
  const report = useReport(props)
  if (!report) return null
  return (
    <View style={styles.row}>
      {report.action ? (
        <TextButton label={report.action.title} onPress={report.action.onPress} />
      ) : (
        <ReportNote {...report} />
      )}
    </View>
  )
}

/** What came of a report, in a caption: read out by VoiceOver when it follows the person's tap. */
export function ReportNote({ note, tapped }: { note?: string; tapped: boolean }) {
  if (!note) return null
  return tapped ? (
    <Announced variant="caption" tone="secondary">
      {note}
    </Announced>
  ) : (
    <Text variant="caption" tone="secondary">
      {note}
    </Text>
  )
}

/**
 * A failure's report: Report while it can be sent, else what came of it. Nothing for a failure that
 * is no fault to report, or none the page still holds.
 */
export function useReport({
  failure,
  title,
  reports,
}: {
  failure: EngineFailure | undefined
  title: string
  reports: Reports
}): { action?: CalloutAction; note?: string; tapped: boolean } | undefined {
  const id = failure?.report
  const [tapped, setTapped] = useState(false)
  const status = useSyncExternalStore(reports.subscribe, () => (id ? reports.status(id) : "ready"))
  if (!failure?.report) return undefined
  if (status === "ready")
    return {
      action: {
        title: copy.report,
        onPress: () => {
          setTapped(true)
          void reports.send(failure, title)
        },
      },
      tapped,
    }
  return {
    note: status === "sending" ? copy.sending : status === "sent" ? copy.sent : copy.unsent,
    tapped: tapped && status !== "sending",
  }
}

const styles = StyleSheet.create({ row: { flexDirection: "row" } })
