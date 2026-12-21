import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import { Linking, Platform } from "react-native"
import { Callout, Text, type CalloutAction, type IconName } from "@obsidion/mobile-ds"
import {
  debugText,
  failureTile,
  offersReport,
  wordsTile,
  type FailureTile,
} from "../../logic/failure/failure"
import { fill, sentences } from "../../logic/fill/fill"
import type { Reports } from "../../logic/report/report"
import { ReportNote, useReport } from "../ReportAction/ReportAction"
import { copy, openSettings, tryAgain } from "./FailureMessage.copy"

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

/** The tile `FailureMessage` draws for a failure, in the caller's `words` or the app's own. */
export const tileOf = (
  failure: EngineFailure,
  words?: string,
  tone?: FailureTile["tone"],
): FailureTile => (words ? wordsTile(words, failure, tone) : failureTile(failure, copy))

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
  const tile = tileOf(failure, own, tone)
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
      {(report?.note || __DEV__) && (
        <>
          {report && <ReportNote {...report} />}
          <Debug text={debugText(failure)} />
        </>
      )}
    </Callout>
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
