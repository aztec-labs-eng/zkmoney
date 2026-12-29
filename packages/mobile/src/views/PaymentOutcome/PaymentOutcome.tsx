import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import { StyleSheet, View } from "react-native"
import {
  Button,
  Callout,
  type DetailItem,
  DetailRows,
  Disc,
  Sheet,
  SheetHead,
  size,
  space,
  StatusBadge,
  StatusPill,
  Text,
} from "@obsidion/mobile-ds"
import { copy as activityCopy } from "../../logic/activity/activity.copy"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { sentences } from "../../logic/fill/fill"
import { copy } from "../../logic/outcome/outcome.copy"
import type { Outcome } from "../../logic/outcome/outcome"
import type { Reports } from "../../logic/report/report"
import { DebugTrace } from "../FailureMessage/FailureMessage"
import { tryAgain } from "../FailureMessage/FailureMessage.copy"
import { copy as reportCopy } from "../ReportAction/ReportAction.copy"
import { ReportNote, useReport } from "../ReportAction/ReportAction"

interface Props {
  outcome: Outcome
  /** The payment's failure, which Report sends, while the page still holds it. */
  failure?: EngineFailure | undefined
  reports: Reports
  /** Copies the failure's trace, on a build that shows debug lines. */
  engine?: Pick<EngineClient, "request">
  /** Try again, where the payment can run again. */
  onRetry?: (() => void) | undefined
  /** VoiceOver reads the tile as it appears: the outcome took the place of a sheet on screen. */
  announce?: boolean
}

/**
 * A failed payment's outcome, Paper's M1.4, with Report while the page still holds the failure and
 * Try again where the payment can run again. It is read-only, so its sheet has no close cross.
 */
export function PaymentOutcome({ outcome, failure, reports, engine, onRetry, announce }: Props) {
  const { title, subtitle, amount, facts, tile, standing } = outcome
  const report = useReport({ failure, title: sentences(tile.title, tile.body), reports })
  const status = standing
    ? { value: <StatusBadge {...standing} />, spoken: standing.label }
    : {
        value: <StatusPill label={activityCopy.status.failed} icon="x-bold" tone="failed" />,
        spoken: activityCopy.status.failed,
      }
  const rows: DetailItem[] = [
    standing
      ? [copy.facts.amount, amount]
      : {
          label: copy.facts.amount,
          value: (
            <Text variant="bodyMed" tone="secondary" style={styles.struck}>
              {amount}
            </Text>
          ),
          spoken: amount,
        },
    ...facts,
    { label: copy.facts.status, ...status },
  ]
  return (
    <>
      <SheetHead
        title={title}
        subtitle={subtitle}
        mark={<Disc icon={outcome.icon} tone="control" size={size.outcomeMark} badge="failed" />}
      />
      <DetailRows rows={rows} />
      <Callout tone="bad" title={tile.title} body={tile.body} announce={announce}>
        {report?.note && <ReportNote {...report} />}
      </Callout>
      {engine && failure && <DebugTrace failure={failure} engine={engine} />}
      {(report || onRetry) && (
        <View style={styles.buttons}>
          {report && (
            // Stays once tapped, so Try again keeps its place while the tile says what came of it.
            <View style={styles.half}>
              <Button
                buttonStyle="secondary"
                title={reportCopy.report}
                isDisabled={!report.action}
                onPress={() => report.action?.onPress()}
              />
            </View>
          )}
          {onRetry && (
            <View style={styles.half}>
              <Button title={tryAgain} onPress={onRetry} />
            </View>
          )}
        </View>
      )}
    </>
  )
}

/**
 * The outcome in a sheet of its own: that of the failed payment Wallet carries, from its tile or a
 * send's row there, or of the queued payment a restart dropped, from its tile.
 */
export function OutcomeSheet({ onClose, ...props }: Props & { onClose(): void }) {
  return (
    <Sheet onClose={onClose}>
      <PaymentOutcome {...props} />
    </Sheet>
  )
}

const styles = StyleSheet.create({
  struck: { textDecorationLine: "line-through" },
  buttons: { flexDirection: "row", gap: space[12] },
  half: { flex: 1 },
})
