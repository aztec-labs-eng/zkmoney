import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import { useEffect } from "react"
import { Linking, Platform, StyleSheet, View } from "react-native"
import {
  Callout,
  space,
  Text,
  TextButton,
  type CalloutAction,
  type IconName,
} from "@obsidion/mobile-ds"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import {
  debugText,
  failureTile,
  offersReport,
  wordsTile,
  type FailureTile,
} from "../../logic/failure/failure"
import { fill, sentences } from "../../logic/fill/fill"
import type { Reports } from "../../logic/report/report"
import { useCopy } from "../../hooks/useCopy"
import { ReportNote, useReport } from "../ReportAction/ReportAction"
import { copy, debugCopy, openSettings, tryAgain } from "./FailureMessage.copy"

/** The glyph of a failure whose tone's own does not say enough, by code. */
const GLYPHS: Readonly<Record<string, IconName>> = {
  "wallet.notReady": "hourglass-line",
  "account.unlockFailed": "key-line",
  "passkey.unasked": "key-line",
  "passkey.noScreenLock": "lock-key",
  "sponsorship.feesTooHigh": "trend-up",
}

/** The phone's settings, where a screen lock is set: Android's security page, iOS's Settings. */
const toSettings = () =>
  void (Platform.OS === "android"
    ? Linking.sendIntent("android.settings.SECURITY_SETTINGS").catch(() => Linking.openSettings())
    : Linking.openSettings())

/**
 * A failure as a tile in the app's words: a title, a line with what to do, Open Settings for a
 * phone with no screen lock, Try again where the request can run again, and Report when it is a
 * fault to report. A network that did not answer is amber and has no Report, and neither has a
 * wait or a result, amber or grey by its code. `tag`, without its @, names the payee in the words
 * that name one. `words` stand in for the app's, as a move's say whether its money moved. They
 * make a red tile, or an amber one when the network did not answer, unless `tone` says otherwise.
 */
export function FailureMessage({
  failure,
  reports,
  tag = "",
  words: own,
  tone,
  onRetry,
}: {
  failure: EngineFailure
  reports: Reports
  tag?: string
  words?: string
  tone?: FailureTile["tone"]
  onRetry?(): void
}) {
  const tile: FailureTile = own ? wordsTile(own, failure, tone) : failureTile(failure, copy)
  const title = fill(tile.title, { tag })
  const body = tile.body && fill(tile.body, { tag })
  const reported = useReport({ failure, title: sentences(title, body), reports })
  const report = offersReport(failure, copy, tile) ? reported : undefined
  const actions: CalloutAction[] = [
    ...(failure.code === "passkey.noScreenLock"
      ? [{ title: openSettings, onPress: toSettings }]
      : []),
    ...(onRetry ? [{ title: tryAgain, onPress: onRetry }] : []),
    ...(report?.action ? [report.action] : []),
  ]
  return (
    <Callout
      tone={tile.tone}
      icon={failure.unreachable ? "wifi-slash" : own ? undefined : GLYPHS[failure.code]}
      title={title}
      body={body}
      announce
      actions={actions}
    >
      {(report?.note || SHOWS_DEBUG) && (
        <>
          {report && <ReportNote {...report} />}
          <Debug text={debugText(failure)} />
        </>
      )}
    </Callout>
  )
}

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

/** A failure's code and debug text. */
export function Debug({ text }: { text: string }) {
  return SHOWS_DEBUG ? (
    <Text variant="caption" tone="muted" selectable>
      {text}
    </Text>
  ) : null
}

const styles = StyleSheet.create({ trace: { alignItems: "flex-start", gap: space[4] } })
