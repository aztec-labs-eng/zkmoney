import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import { useEffect } from "react"
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native"
import { Announced, space, Text, TextButton } from "@obsidion/mobile-ds"
import { debugText, failureWords } from "../../logic/failure/failure"
import { fill } from "../../logic/fill/fill"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import type { Reports } from "../../logic/report/report"
import { useCopy } from "../../hooks/useCopy"
import { ReportAction } from "../ReportAction/ReportAction"
import { copy, debugCopy, tryAgain } from "./FailureMessage.copy"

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
/** This test build shows its debug lines in every build, a release one too. */
const SHOWS_DEBUG = true

/**
 * The debug line under a failure, and Copy details, which copies it with the page's
 * trace of the failure while the page still holds it.
 */
export function DebugTrace({
  failure,
  engine,
}: {
  failure: EngineFailure
  engine: Pick<EngineClient, "request">
}) {
  const { copied, copyText } = useCopy()
  const text = debugText(failure)
  const traced = async () => {
    const reply = failure.report
      ? await engine.request("failureTrace", { failure: failure.report })
      : undefined
    return reply?.ok ? `${text}\n\n${reply.value}` : text
  }
  // Metro's terminal and the log box get the trace as the failure shows.
  useEffect(() => {
    if (SHOWS_DEBUG) void traced().then((trace) => console.warn(`[failure] ${trace}`))
  }, [failure.report, text])
  if (!SHOWS_DEBUG) return null
  const copyTrace = async () => void copyText("trace", await traced())
  return (
    <View style={styles.trace}>
      <Text variant="caption" tone="muted" selectable>
        {text}
      </Text>
      <TextButton
        label={copied === "trace" ? debugCopy.copied : debugCopy.copyDetails}
        onPress={() => void copyTrace()}
      />
    </View>
  )
}

export function Debug({ text }: { text: string }) {
  return SHOWS_DEBUG ? (
    <Text variant="caption" tone="muted" selectable>
      {text}
    </Text>
  ) : null
}

const styles = StyleSheet.create({
  failure: { gap: space[4] },
  retry: { alignSelf: "flex-start" },
  trace: { alignItems: "flex-start", gap: space[4] },
})
