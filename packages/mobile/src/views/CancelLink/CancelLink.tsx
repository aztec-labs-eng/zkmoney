import type { ActivityItem, EngineFailure } from "@obsidion/mobile-engine/protocol"
import { useEffect, useState, useSyncExternalStore } from "react"
import { AccessibilityInfo, StyleSheet, View } from "react-native"
import {
  Button,
  Disc,
  Notice,
  NoteLine,
  SheetHead,
  size,
  space,
  Text,
  useHaptic,
} from "@obsidion/mobile-ds"
import { figure } from "../../logic/activity/activity"
import { signed } from "../../logic/amount/amount"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { failureWords, paymentFailed } from "../../logic/failure/failure"
import { fill, sentences } from "../../logic/fill/fill"
import {
  cancelStep,
  outrunCancel,
  type CancelAsked,
  type CancelStep,
} from "../../logic/links/cancelLink"
import { cancelOutcome } from "../../logic/outcome/outcome"
import { beatWords, type EnginePayment } from "../../logic/payment/payment"
import { copy as failureCopy } from "../FailureMessage/FailureMessage.copy"
import { PaymentOutcome } from "../PaymentOutcome/PaymentOutcome"
import { ReportAction } from "../ReportAction/ReportAction"
import { copy } from "./CancelLink.copy"

/** A made paylink's cancel: where it stands, and Cancel link, which asks the page for it. */
export interface CancelRun {
  step: CancelStep
  cancel(): void
  /**
   * The sheet can close: not while the cancel prepares, asks the passkey or proves. Once it is on its
   * way to the network the page carries it on without the sheet.
   */
  closable: boolean
  /** The account's payment, whose `phoneKey` names the phone's check in place of the passkey. */
  payment: EnginePayment | undefined
}

/**
 * The cancel of `item`, which the detail sheet holds so its one `Sheet` stays up from the detail
 * to the cancel and back. VoiceOver hears each step that takes the focused button's place.
 */
export function useCancelLink(engine: EngineClient, item: ActivityItem): CancelRun {
  const payment = useSyncExternalStore(engine.payment.subscribe, engine.payment.get)
  const [asked, setAsked] = useState<CancelAsked>()
  const step = outrunCancel(cancelStep(asked, payment), item)
  const said = spoken(step, figure(item), payment)
  useEffect(() => {
    if (said) AccessibilityInfo.announceForAccessibility(said)
  }, [said])
  // How each Cancel link ended, "already claimed" included. A closed passkey sheet asks again.
  const outcome =
    step.kind === "cancelled" ? "success" : step.kind === "failed" ? "failure" : undefined
  useHaptic(asked && outcome && `${outcome}:${asked.at}`, outcome)
  const cancel = async () => {
    const at = Date.now()
    setAsked({ at })
    const reply = await engine.requestSigned("cancelPaylink", { id: item.id })
    setAsked((now) => (now?.at === at ? { at, reply } : now))
  }
  return {
    step,
    cancel: () => void cancel(),
    closable: step.kind !== "cancelling" || step.beat === "sending",
    payment,
  }
}

interface Props {
  run: CancelRun
  /** The paylink the account made, which the activity offers to cancel. */
  item: ActivityItem
  reports: EngineClient["reports"]
  /** Keep link: back to the link's detail. */
  onKeep(): void
  onClose(): void
}

/**
 * A made paylink's cancel, inside its detail sheet: the Content System's destructive confirmation,
 * then the cancel's steps and how it ended. The money comes back to the balance.
 */
export function CancelLink({ run, item, reports, onKeep, onClose }: Props) {
  const { step } = run
  const amount = figure(item)
  if (step.kind === "failed" && cancelFailed(step.failure))
    return (
      <PaymentOutcome
        outcome={cancelOutcome(item, Date.now())}
        failure={step.failure}
        reports={reports}
        onRetry={run.cancel}
        announce
      />
    )
  return (
    <>
      <SheetHead
        title={step.kind === "confirm" ? copy.title : signed(amount, "in")}
        mark={<Disc icon="link" size={size.optionMark} />}
      />
      <View style={styles.body}>
        <Body
          step={step}
          amount={amount}
          reports={reports}
          payment={run.payment}
          onCancel={run.cancel}
          onKeep={onKeep}
          onClose={onClose}
        />
      </View>
    </>
  )
}

/** Where a payment's words for a failure don't fit a cancel, the cancel's own. */
const cancelFailureCopy = {
  ...failureCopy,
  byCode: { ...failureCopy.byCode, ...copy.failed.byCode },
}

/** Paper's M7.1: the paylink still stands. Already claimed and Too late to cancel keep their Notice. */
const cancelFailed = (failure: EngineFailure) =>
  !failure.linkCancel && paymentFailed(failure, cancelFailureCopy)

/**
 * A failed cancel's words: why it moved nothing, or why it failed and that nothing moved, unless the
 * page went away before it replied.
 */
function failedWords({ linkCancel, ...failure }: EngineFailure) {
  if (linkCancel) return copy[linkCancel]
  const why = failureWords(failure, cancelFailureCopy)
  return {
    title: copy.failed.title,
    body: failure.code === "wallet.lost" ? why : sentences(why, copy.failed.body),
  }
}

/** What VoiceOver hears as the step changes: the passkey's ask, the wait, and how it ended. */
function spoken(
  step: CancelStep,
  amount: string,
  payment: EnginePayment | undefined,
): string | undefined {
  if (step.kind === "cancelling")
    return step.beat === "passkey" || step.beat === "landing"
      ? beatWords(copy.beat, step.beat, payment)
      : undefined
  if (step.kind === "cancelled")
    return sentences(copy.cancelled.title, fill(copy.cancelled.body, { amount }))
  // The outcome's tile says its own.
  if (step.kind === "failed" && !cancelFailed(step.failure)) {
    const { title, body } = failedWords(step.failure)
    return sentences(title, body)
  }
  return undefined
}

function Body({
  step,
  amount,
  reports,
  payment,
  onCancel,
  onKeep,
  onClose,
}: {
  step: CancelStep
  amount: string
  reports: EngineClient["reports"]
  payment: EnginePayment | undefined
  onCancel(): void
  onKeep(): void
  onClose(): void
}) {
  switch (step.kind) {
    case "confirm":
      return (
        <>
          <Text tone="secondary" align="center">
            {fill(copy.body, { amount })}
          </Text>
          {step.waitsForLast && <NoteLine icon="clock" label={copy.beat.landing} />}
          <View style={styles.buttons}>
            <View style={styles.half}>
              <Button buttonStyle="secondary" title={copy.keep} onPress={onKeep} />
            </View>
            <View style={styles.half}>
              <Button
                buttonStyle="danger"
                title={copy.cancel}
                isDisabled={step.waitsForLast}
                onPress={onCancel}
              />
            </View>
          </View>
        </>
      )
    case "cancelling":
      return <Notice icon="link" title={beatWords(copy.beat, step.beat, payment)} busy />
    case "cancelled":
      return (
        <>
          <Notice
            icon="check"
            tone="brand"
            title={copy.cancelled.title}
            body={fill(copy.cancelled.body, { amount })}
          />
          <Button title={copy.cancelled.done} onPress={onClose} />
        </>
      )
    case "failed": {
      const { title, body } = failedWords(step.failure)
      if (step.failure.linkCancel)
        return (
          <>
            <Notice icon="hourglass" tone="warn" title={title} body={body} />
            <Button buttonStyle="secondary" title={copy.close} onPress={onClose} />
          </>
        )
      return (
        <>
          <Notice icon="alert" tone="bad" title={title} body={body}>
            <ReportAction failure={step.failure} title={title} reports={reports} />
          </Notice>
          <Button title={copy.failed.retry} onPress={onCancel} />
        </>
      )
    }
  }
}

const styles = StyleSheet.create({
  body: { gap: space[16] },
  buttons: { flexDirection: "row", gap: space[12] },
  half: { flex: 1 },
})
